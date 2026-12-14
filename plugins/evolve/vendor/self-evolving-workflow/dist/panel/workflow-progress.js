import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const SAFE_PATH_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_RUN_FILE_READ_BYTES = 512 * 1024;
const ALLOWED_RUN_FILE_PREFIX_RE = /^(?:report\.md|knowledge-reads\.json|(?:evidence|outputs|work)\/.+)$/;
function normalizePathKey(p) {
    const norm = resolve(p).replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? norm.toLowerCase() : norm;
}
function normalizeRepoRelPath(p) {
    return String(p || '')
        .trim()
        .replace(/\\/g, '/')
        .replace(/^\.\//, '')
        .replace(/^\/+/, '');
}
function repoPathsMatch(declaredPath, actualPath) {
    const d = normalizeRepoRelPath(declaredPath);
    const a = normalizeRepoRelPath(actualPath);
    if (!d || !a)
        return false;
    if (d === a)
        return true;
    if (d.endsWith('/'))
        return a.startsWith(d);
    return a.endsWith(`/${d}`) || d.endsWith(`/${a}`);
}
function readJsonSafe(filePath) {
    try {
        if (!existsSync(filePath))
            return null;
        return JSON.parse(readFileSync(filePath, 'utf8'));
    }
    catch {
        return null;
    }
}
function runOrderNum(runId) {
    const m = /(\d+)/.exec(runId);
    return m ? Number(m[1]) : 0;
}
function listRunDirsDesc(sessionRunsDir) {
    if (!existsSync(sessionRunsDir))
        return [];
    try {
        return readdirSync(sessionRunsDir, { withFileTypes: true })
            .filter(entry => entry.isDirectory() && SAFE_PATH_SEGMENT_RE.test(entry.name))
            .map(entry => entry.name)
            .sort((a, b) => runOrderNum(b) - runOrderNum(a) || b.localeCompare(a));
    }
    catch {
        return [];
    }
}
function normalizeTaskStatusToken(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s)
        return null;
    if (s === 'completed' || s === 'done' || s === 'passed' || s === 'pass' || s === 'ok' || s === 'succeeded')
        return 'completed';
    if (s === 'active' || s === 'running' || s === 'in_progress' || s === 'in-progress')
        return 'active';
    if (s === 'blocked' || s === 'needs_input')
        return 'blocked';
    if (s === 'failed' || s === 'fail' || s === 'error')
        return 'failed';
    if (s === 'pending' || s === 'queued' || s === 'todo')
        return 'pending';
    return null;
}
function normalizeExecutionStatusToken(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (s === 'completed' || s === 'done' || s === 'passed')
        return 'completed';
    if (s === 'partial' || s === 'in_progress' || s === 'running')
        return 'partial';
    if (s === 'blocked' || s === 'failed')
        return 'blocked';
    return null;
}
function extractTaskFiles(rawFiles) {
    if (!Array.isArray(rawFiles))
        return [];
    const out = [];
    for (const item of rawFiles) {
        if (typeof item === 'string' && item.trim()) {
            out.push(normalizeRepoRelPath(item));
        }
        else if (item && typeof item === 'object') {
            const rec = item;
            const pathVal = typeof rec.path === 'string' ? rec.path : typeof rec.file === 'string' ? rec.file : '';
            if (pathVal.trim())
                out.push(normalizeRepoRelPath(pathVal));
        }
    }
    return [...new Set(out)];
}
function parseMarkdownWaves(markdown) {
    const waves = [];
    const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
    let cur = null;
    for (const line of lines) {
        const heading = /^#{2,4}\s+(?:Wave|波次)\s*(\d+)\b[:：\s-]*(.*)$/i.exec(line.trim());
        if (heading) {
            const order = Number(heading[1]);
            const suffix = heading[2]?.trim();
            cur = {
                id: `wave-${order}`,
                order,
                name: suffix ? `Wave ${order}: ${suffix}` : `Wave ${order}`,
                taskIds: [],
            };
            waves.push(cur);
            continue;
        }
        if (cur) {
            const taskMatches = line.matchAll(/\b((?:TASK|T|W\d+)[-_][A-Za-z0-9._-]+)\b/g);
            for (const m of taskMatches) {
                const tid = m[1];
                if (tid && !cur.taskIds.includes(tid))
                    cur.taskIds.push(tid);
            }
        }
    }
    return waves.filter(w => w.taskIds.length > 0);
}
function runGitCommand(cwd, args, timeoutMs = 2500, signal) {
    return new Promise(resolveDone => {
        if (signal?.aborted) {
            resolveDone({ ok: false, stdout: '' });
            return;
        }
        execFile('git', args, {
            cwd,
            timeout: timeoutMs,
            maxBuffer: 2 * 1024 * 1024,
            windowsHide: true,
            ...(signal ? { signal } : {}),
        }, (err, stdout) => {
            if (err) {
                resolveDone({ ok: false, stdout: '' });
                return;
            }
            resolveDone({ ok: true, stdout: String(stdout ?? '') });
        });
    });
}
export async function detectGitBranch(root, signal) {
    const res = await runGitCommand(root, ['rev-parse', '--abbrev-ref', 'HEAD'], 1500, signal);
    if (!res.ok)
        return null;
    const branch = res.stdout.trim();
    return branch && branch !== 'HEAD' ? branch : null;
}
export function parseGitWorktreeListPorcelain(stdout) {
    const entries = [];
    let currentPath = '';
    let currentBranch = null;
    const flush = () => {
        if (currentPath) {
            entries.push({ path: currentPath, branch: currentBranch });
        }
        currentPath = '';
        currentBranch = null;
    };
    for (const rawLine of String(stdout || '').replace(/\r\n/g, '\n').split('\n')) {
        const line = rawLine.trim();
        if (!line) {
            flush();
            continue;
        }
        if (line.startsWith('worktree ')) {
            flush();
            currentPath = line.slice('worktree '.length).trim();
        }
        else if (line.startsWith('branch ')) {
            const ref = line.slice('branch '.length).trim();
            currentBranch = ref.replace(/^refs\/heads\//, '');
        }
    }
    flush();
    return entries;
}
export function parseGitStatusPorcelain(stdout) {
    const files = [];
    for (const line of String(stdout || '').replace(/\r\n/g, '\n').split('\n')) {
        if (line.length < 4)
            continue;
        let rel = line.slice(3).trim();
        const arrowIdx = rel.indexOf(' -> ');
        if (arrowIdx !== -1)
            rel = rel.slice(arrowIdx + 4).trim();
        if (rel.startsWith('"') && rel.endsWith('"'))
            rel = rel.slice(1, -1);
        const norm = normalizeRepoRelPath(rel);
        if (norm)
            files.push(norm);
    }
    return [...new Set(files)];
}
export function readLocalRunFile(roots, input) {
    const sessionId = String(input?.sessionId || '').trim();
    const runId = String(input?.runId || '').trim();
    const rawRel = String(input?.relativePath || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!sessionId || sessionId.startsWith('-') || !SAFE_PATH_SEGMENT_RE.test(sessionId)) {
        return { found: false, error: 'Invalid sessionId' };
    }
    if (!runId || runId.startsWith('-') || !SAFE_PATH_SEGMENT_RE.test(runId)) {
        return { found: false, error: 'Invalid runId' };
    }
    if (!rawRel || rawRel.startsWith('/') || rawRel.includes('..') || !ALLOWED_RUN_FILE_PREFIX_RE.test(rawRel)) {
        return { found: false, error: `Invalid run file path: ${rawRel}` };
    }
    const relSegments = rawRel.split('/').filter(Boolean);
    if (!relSegments.length || relSegments.some(seg => seg === '.' || seg === '..')) {
        return { found: false, error: `Invalid run file path: ${rawRel}` };
    }
    for (const baseRoot of roots) {
        if (!baseRoot || !existsSync(baseRoot))
            continue;
        const runDir = resolve(baseRoot, '.evolve', 'runs', sessionId, runId);
        const targetPath = resolve(runDir, ...relSegments);
        const normRunDir = normalizePathKey(runDir);
        const normTarget = normalizePathKey(targetPath);
        if (!normTarget.startsWith(`${normRunDir}/`))
            continue;
        if (!existsSync(targetPath))
            continue;
        try {
            const st = statSync(targetPath);
            if (!st.isFile())
                continue;
            const buf = readFileSync(targetPath);
            const truncated = buf.length > MAX_RUN_FILE_READ_BYTES;
            const slice = truncated ? buf.subarray(0, MAX_RUN_FILE_READ_BYTES) : buf;
            const sha256 = createHash('sha256').update(buf).digest('hex');
            return {
                found: true,
                content: slice.toString('utf8'),
                path: rawRel,
                filePath: `.evolve/runs/${sessionId}/${runId}/${rawRel}`,
                sizeBytes: buf.length,
                sha256,
                truncated,
            };
        }
        catch (err) {
            return { found: false, error: err instanceof Error ? err.message : String(err) };
        }
    }
    return { found: false, error: `Run file not found: ${rawRel}` };
}
export async function readRunFileWithWorktreeFallback(root, input, signal) {
    const direct = readLocalRunFile([root], input);
    if (direct.found)
        return direct;
    const wtRes = await runGitCommand(root, ['-c', 'core.quotepath=false', 'worktree', 'list', '--porcelain'], 2000, signal);
    if (!wtRes.ok || !wtRes.stdout)
        return direct;
    const curKey = normalizePathKey(root);
    const siblings = parseGitWorktreeListPorcelain(wtRes.stdout)
        .map(e => e.path)
        .filter(p => p && normalizePathKey(p) !== curKey)
        .slice(0, 10);
    if (!siblings.length)
        return direct;
    return readLocalRunFile(siblings, input);
}
export function resolveWorkspaceFilePath(root, rawInput, basePath) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed || trimmed.includes('\0')) {
        return { ok: false, reason: 'Empty or invalid file path' };
    }
    let stripped = trimmed;
    let line;
    const hashLine = /#L(\d+)(?:-L?\d+)?$/i.exec(stripped);
    if (hashLine) {
        line = Number(hashLine[1]);
        stripped = stripped.slice(0, hashLine.index);
    }
    else {
        const colonLine = /:(\d+)(?::\d+)?$/.exec(stripped);
        if (colonLine && !/^[A-Za-z]:\d+$/.test(stripped)) {
            line = Number(colonLine[1]);
            stripped = stripped.slice(0, colonLine.index);
        }
    }
    let candidate = stripped;
    if (/^file:\/\//i.test(candidate)) {
        try {
            candidate = fileURLToPath(candidate);
        }
        catch {
            return { ok: false, reason: 'Invalid file:// URI' };
        }
    }
    const canonicalRoot = existsSync(root) ? realpathSync(root) : resolve(root);
    const rootKey = normalizePathKey(canonicalRoot);
    const candidates = [];
    if (isAbsolute(candidate)) {
        candidates.push(resolve(candidate));
    }
    else {
        if (basePath && basePath.trim()) {
            const baseAbs = isAbsolute(basePath) ? resolve(basePath) : resolve(canonicalRoot, basePath);
            const baseDir = existsSync(baseAbs) && statSync(baseAbs).isFile() ? dirname(baseAbs) : baseAbs;
            candidates.push(resolve(baseDir, candidate));
        }
        candidates.push(resolve(canonicalRoot, candidate));
    }
    for (const abs of candidates) {
        const resolved = existsSync(abs) ? realpathSync(abs) : abs;
        const key = normalizePathKey(resolved);
        if (key !== rootKey && !key.startsWith(`${rootKey}/`)) {
            continue;
        }
        if (existsSync(resolved) && statSync(resolved).isFile()) {
            return {
                ok: true,
                resolvedPath: resolved,
                fileUri: pathToFileURL(resolved).href,
                ...(line !== undefined ? { line } : {}),
            };
        }
    }
    return { ok: false, reason: `File not found inside workspace: ${rawInput}` };
}
export async function inspectWorkflowExecutionProgress(root, input, signal) {
    const sessionId = String(input?.sessionId || '').trim();
    const now = Date.now();
    const empty = (reason) => ({
        available: false,
        sessionId,
        planRunId: null,
        executeRunId: null,
        totalTasks: 0,
        completedTasks: 0,
        activeWaveId: null,
        waves: [],
        worktrees: [],
        scannedAt: now,
        reason,
    });
    if (!root || !existsSync(root))
        return empty('workspace_unavailable');
    if (!sessionId || sessionId.startsWith('-') || !SAFE_PATH_SEGMENT_RE.test(sessionId)) {
        return empty('invalid_session_id');
    }
    const runsBase = resolve(root, '.evolve', 'runs');
    const sessionRunsDir = resolve(runsBase, sessionId);
    if (!normalizePathKey(sessionRunsDir).startsWith(`${normalizePathKey(runsBase)}/`)) {
        return empty('invalid_session_path');
    }
    const allRuns = listRunDirsDesc(sessionRunsDir);
    if (!allRuns.length)
        return empty('no_runs');
    const hasPlanArtifacts = (runId) => {
        const outDir = resolve(sessionRunsDir, runId, 'outputs');
        return existsSync(resolve(outDir, 'waves.json'))
            || existsSync(resolve(outDir, 'plan.json'))
            || existsSync(resolve(outDir, 'tasks'));
    };
    const hasExecuteArtifacts = (runId) => {
        const runDir = resolve(sessionRunsDir, runId);
        return existsSync(resolve(runDir, 'outputs', 'execution.json'))
            || existsSync(resolve(runDir, 'outputs', 'task-results.json'))
            || existsSync(resolve(runDir, 'evidence', 'summaries'))
            || existsSync(resolve(runDir, 'work', 'progress.json'));
    };
    const candidatePlanIds = [];
    const addPlan = (pid) => {
        const clean = String(pid || '').trim();
        if (clean && SAFE_PATH_SEGMENT_RE.test(clean) && !candidatePlanIds.includes(clean) && hasPlanArtifacts(clean)) {
            candidatePlanIds.push(clean);
        }
    };
    for (const pid of input.planRunIds ?? [])
        addPlan(pid);
    for (const ref of input.executeRuns ?? [])
        addPlan(ref.planRunId);
    addPlan(input.planRunId);
    for (const pid of allRuns.filter(hasPlanArtifacts).reverse())
        addPlan(pid);
    if (!candidatePlanIds.length)
        return empty('no_plan_artifacts');
    // Discover git worktrees & dirty files once for the whole inspection
    const wtListRes = await runGitCommand(root, ['-c', 'core.quotepath=false', 'worktree', 'list', '--porcelain'], 2000, signal);
    const rawWts = wtListRes.ok && wtListRes.stdout
        ? parseGitWorktreeListPorcelain(wtListRes.stdout)
        : [{ path: root, branch: await detectGitBranch(root, signal) }];
    const curKey = normalizePathKey(root);
    const wtEntries = [];
    for (const entry of rawWts.slice(0, 10)) {
        if (!entry.path || !existsSync(entry.path))
            continue;
        const stRes = await runGitCommand(entry.path, ['-c', 'core.quotepath=false', 'status', '--porcelain'], 2000, signal);
        wtEntries.push({
            path: entry.path,
            branch: entry.branch,
            isCurrent: normalizePathKey(entry.path) === curKey,
            name: basename(entry.path) || entry.path,
            dirtyFiles: stRes.ok ? parseGitStatusPorcelain(stRes.stdout) : [],
        });
    }
    const candidateExecIds = new Set();
    if (input.executeRunId && SAFE_PATH_SEGMENT_RE.test(input.executeRunId))
        candidateExecIds.add(input.executeRunId);
    for (const rid of input.executeRunIds ?? []) {
        if (SAFE_PATH_SEGMENT_RE.test(rid))
            candidateExecIds.add(rid);
    }
    for (const ref of input.executeRuns ?? []) {
        if (ref.runId && SAFE_PATH_SEGMENT_RE.test(ref.runId))
            candidateExecIds.add(ref.runId);
    }
    for (const rid of allRuns.filter(hasExecuteArtifacts))
        candidateExecIds.add(rid);
    const orderedExecIds = [...candidateExecIds].sort((a, b) => runOrderNum(a) - runOrderNum(b) || a.localeCompare(b));
    const groups = [];
    for (const planRunId of candidatePlanIds) {
        const planOutputsDir = resolve(sessionRunsDir, planRunId, 'outputs');
        const wavesDoc = readJsonSafe(resolve(planOutputsDir, 'waves.json'));
        const planDoc = readJsonSafe(resolve(planOutputsDir, 'plan.json'));
        let planTextForMention = '';
        try {
            const a = existsSync(resolve(planOutputsDir, 'plan.json')) ? readFileSync(resolve(planOutputsDir, 'plan.json'), 'utf8') : '';
            const b = existsSync(resolve(planOutputsDir, 'waves.json')) ? readFileSync(resolve(planOutputsDir, 'waves.json'), 'utf8') : '';
            planTextForMention = `${a}\n${b}`.toLowerCase();
        }
        catch {
            // ignore
        }
        const taskDefs = new Map();
        const tasksDir = resolve(planOutputsDir, 'tasks');
        if (existsSync(tasksDir)) {
            try {
                for (const f of readdirSync(tasksDir).filter(x => x.endsWith('.json')).sort().slice(0, 160)) {
                    const doc = readJsonSafe(resolve(tasksDir, f));
                    if (!doc || Array.isArray(doc))
                        continue;
                    const id = String(doc.id || f.replace(/\.json$/i, '')).trim();
                    if (!id)
                        continue;
                    const meta = (doc.meta && typeof doc.meta === 'object' ? doc.meta : {});
                    taskDefs.set(id, {
                        id,
                        title: String(doc.title || doc.name || id).trim(),
                        waveId: String(doc.wave || doc.wave_id || meta.wave || meta.wave_id || '').trim(),
                        phase: String(doc.phase || doc.workstream || meta.phase || meta.workstream || '').trim(),
                        targetWorktree: String(doc.target_worktree || meta.target_worktree || '').trim(),
                        dependsOn: Array.isArray(doc.depends_on) ? doc.depends_on.map(d => String(d || '').trim()).filter(Boolean) : [],
                        files: extractTaskFiles(doc.files ?? doc.write_files),
                        planStatus: normalizeTaskStatusToken(doc.status),
                    });
                }
            }
            catch {
                // ignore
            }
        }
        const rawWaves = [];
        const wavesArray = Array.isArray(wavesDoc)
            ? wavesDoc
            : (wavesDoc && typeof wavesDoc === 'object' && Array.isArray(wavesDoc.waves)
                ? wavesDoc.waves
                : []);
        for (let i = 0; i < wavesArray.length; i += 1) {
            const w = wavesArray[i];
            if (!w || typeof w !== 'object')
                continue;
            const rec = w;
            const rawId = String(rec.id || rec.wave_id || '').trim();
            const idOrderMatch = /(\d+)/.exec(rawId);
            const order = typeof rec.order === 'number' && Number.isFinite(rec.order)
                ? rec.order
                : (idOrderMatch ? Number(idOrderMatch[1]) : i + 1);
            const id = rawId || `wave-${order}`;
            const rawIds = Array.isArray(rec.task_ids) ? rec.task_ids : Array.isArray(rec.tasks) ? rec.tasks : [];
            const taskIds = rawIds
                .map(item => (typeof item === 'string' ? item.trim() : (item && typeof item === 'object' ? String(item.id || '').trim() : '')))
                .filter(Boolean);
            const dependsOnWaves = Array.isArray(rec.depends_on_waves)
                ? rec.depends_on_waves.map(d => String(d || '').trim()).filter(Boolean)
                : Array.isArray(rec.depends_on)
                    ? rec.depends_on.map(d => String(d || '').trim()).filter(Boolean)
                    : [];
            rawWaves.push({
                id,
                order,
                name: String(rec.name || rec.title || id).trim(),
                phase: String(rec.phase || rec.workstream || '').trim(),
                targetWorktree: String(rec.target_worktree || '').trim(),
                taskIds,
                dependsOnWaves,
                writeFiles: extractTaskFiles(rec.write_files ?? rec.files),
            });
        }
        if (!rawWaves.length && taskDefs.size > 0) {
            const byWave = new Map();
            for (const td of taskDefs.values()) {
                const wid = td.waveId || 'wave-1';
                if (!byWave.has(wid))
                    byWave.set(wid, []);
                byWave.get(wid).push(td.id);
            }
            let idx = 1;
            for (const [wid, tids] of byWave.entries()) {
                const numMatch = /(\d+)/.exec(wid);
                rawWaves.push({
                    id: wid,
                    order: numMatch ? Number(numMatch[1]) : idx,
                    name: wid,
                    phase: '',
                    targetWorktree: '',
                    taskIds: tids,
                    dependsOnWaves: [],
                    writeFiles: [],
                });
                idx += 1;
            }
        }
        if (!rawWaves.length && planDoc && !Array.isArray(planDoc)) {
            const rec = planDoc;
            if (typeof rec.markdown === 'string' && rec.markdown.trim()) {
                for (const pw of parseMarkdownWaves(rec.markdown)) {
                    rawWaves.push({
                        id: pw.id,
                        order: pw.order,
                        name: pw.name,
                        phase: '',
                        targetWorktree: '',
                        taskIds: pw.taskIds,
                        dependsOnWaves: [],
                        writeFiles: [],
                    });
                }
            }
            else if (Array.isArray(rec.task_ids) && rec.task_ids.length) {
                rawWaves.push({
                    id: 'wave-1',
                    order: 1,
                    name: 'Wave 1',
                    phase: '',
                    targetWorktree: '',
                    taskIds: rec.task_ids.map(x => String(x || '').trim()).filter(Boolean),
                    dependsOnWaves: [],
                    writeFiles: [],
                });
            }
        }
        rawWaves.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
        if (!rawWaves.length)
            continue;
        const canonicalTaskId = new Map();
        for (const w of rawWaves) {
            for (const tid of w.taskIds) {
                if (!taskDefs.has(tid)) {
                    taskDefs.set(tid, {
                        id: tid,
                        title: tid,
                        waveId: w.id,
                        phase: w.phase,
                        targetWorktree: w.targetWorktree,
                        dependsOn: [],
                        files: w.taskIds.length === 1 ? [...w.writeFiles] : [],
                        planStatus: null,
                    });
                }
                else {
                    const td = taskDefs.get(tid);
                    if (!td.waveId)
                        td.waveId = w.id;
                    if (!td.phase && w.phase)
                        td.phase = w.phase;
                    if (!td.targetWorktree && w.targetWorktree)
                        td.targetWorktree = w.targetWorktree;
                    if (!td.files.length && w.taskIds.length === 1 && w.writeFiles.length)
                        td.files = [...w.writeFiles];
                }
                canonicalTaskId.set(tid.toLowerCase(), tid);
            }
        }
        // Aggregate execution evidence across candidate execute runs
        const statusByTask = new Map();
        const runSummaries = [];
        const cumulativeDone = new Set();
        let latestExecRunId = null;
        let latestExecStatus;
        for (const execRunId of orderedExecIds) {
            const execDir = resolve(sessionRunsDir, execRunId);
            if (!existsSync(execDir))
                continue;
            let matchedThisRun = false;
            const runCompletedIds = [];
            let runExecStatus;
            const taskResults = readJsonSafe(resolve(execDir, 'outputs', 'task-results.json'));
            const taskResultList = Array.isArray(taskResults)
                ? taskResults
                : (taskResults && typeof taskResults === 'object' && Array.isArray(taskResults.tasks)
                    ? taskResults.tasks
                    : (taskResults && typeof taskResults === 'object' && Array.isArray(taskResults.results)
                        ? taskResults.results
                        : []));
            for (const item of taskResultList) {
                if (!item || typeof item !== 'object')
                    continue;
                const rec = item;
                const rawTid = String(rec.id || rec.task_id || '').trim();
                const tid = canonicalTaskId.get(rawTid.toLowerCase());
                if (!tid)
                    continue;
                matchedThisRun = true;
                const st = normalizeTaskStatusToken(rec.status ?? rec.verdict) ?? 'completed';
                statusByTask.set(tid, {
                    status: st,
                    source: 'task-results',
                    ...(typeof rec.summary_path === 'string' ? { summaryPath: rec.summary_path } : {}),
                    ...(st === 'completed' ? { completedInRunId: execRunId } : {}),
                    ...(typeof rec.verification === 'string' ? { verification: rec.verification } : {}),
                });
                if (st === 'completed') {
                    runCompletedIds.push(tid);
                    cumulativeDone.add(tid);
                }
            }
            const execDoc = readJsonSafe(resolve(execDir, 'outputs', 'execution.json'));
            if (execDoc && !Array.isArray(execDoc)) {
                const rec = execDoc;
                const stToken = normalizeExecutionStatusToken(rec.status ?? rec.execution_status);
                if (stToken)
                    runExecStatus = stToken;
                const doneList = Array.isArray(rec.completed_tasks)
                    ? rec.completed_tasks
                    : Array.isArray(rec.completed_task_ids)
                        ? rec.completed_task_ids
                        : [];
                for (const rawTid of doneList) {
                    const tid = canonicalTaskId.get(String(rawTid || '').trim().toLowerCase());
                    if (!tid)
                        continue;
                    matchedThisRun = true;
                    if (!statusByTask.has(tid) || statusByTask.get(tid).status !== 'completed') {
                        statusByTask.set(tid, { status: 'completed', source: 'execution', completedInRunId: execRunId });
                    }
                    if (!runCompletedIds.includes(tid))
                        runCompletedIds.push(tid);
                    cumulativeDone.add(tid);
                }
            }
            const summariesDir = resolve(execDir, 'evidence', 'summaries');
            if (existsSync(summariesDir)) {
                try {
                    for (const fname of readdirSync(summariesDir).filter(x => x.endsWith('.md'))) {
                        const stem = fname.replace(/\.md$/i, '');
                        const tid = canonicalTaskId.get(stem.toLowerCase());
                        if (!tid)
                            continue;
                        matchedThisRun = true;
                        const prev = statusByTask.get(tid);
                        const relSummary = `evidence/summaries/${fname}`;
                        if (!prev) {
                            statusByTask.set(tid, { status: 'completed', source: 'evidence-summary', summaryPath: relSummary, completedInRunId: execRunId });
                            if (!runCompletedIds.includes(tid))
                                runCompletedIds.push(tid);
                            cumulativeDone.add(tid);
                        }
                        else if (!prev.summaryPath) {
                            prev.summaryPath = relSummary;
                        }
                    }
                }
                catch {
                    // ignore
                }
            }
            if (matchedThisRun || execRunId === input.executeRunId) {
                latestExecRunId = execRunId;
                if (runExecStatus)
                    latestExecStatus = runExecStatus;
                runSummaries.push({
                    runId: execRunId,
                    ...(runExecStatus ? { executionStatus: runExecStatus } : {}),
                    completedTaskIds: runCompletedIds,
                    cumulativeCompleted: cumulativeDone.size,
                    totalTasks: taskDefs.size,
                });
            }
        }
        // 3-layer worktree diff attribution guard:
        // (1) worktree isolation, (2) depends_on gating, (3) shared-file deduplication against completed tasks
        const completedFilesByWt = new Map();
        for (const [tid, st] of statusByTask.entries()) {
            if (st.status !== 'completed')
                continue;
            const td = taskDefs.get(tid);
            if (!td)
                continue;
            const wtKey = td.targetWorktree.toLowerCase() || '__default__';
            if (!completedFilesByWt.has(wtKey))
                completedFilesByWt.set(wtKey, new Set());
            for (const f of td.files)
                completedFilesByWt.get(wtKey).add(f);
        }
        const worktreeActivities = wtEntries.map(wt => {
            const matchedTasks = [];
            const evidenceTasks = [];
            const matchedFiles = new Set();
            const wtNameLower = wt.name.toLowerCase();
            const wtBranchLower = (wt.branch || '').toLowerCase();
            for (const td of taskDefs.values()) {
                const declaredWt = td.targetWorktree.toLowerCase();
                const wtMatches = !declaredWt
                    ? wt.isCurrent
                    : (declaredWt === wtNameLower || declaredWt === wtBranchLower || wt.path.toLowerCase().endsWith(`/${declaredWt}`) || wt.path.toLowerCase().endsWith(`\\${declaredWt}`));
                if (!wtMatches)
                    continue;
                const existing = statusByTask.get(td.id);
                if (existing?.status === 'completed') {
                    evidenceTasks.push(td.id);
                    continue;
                }
                // Dependency gate: only attribute active diff if all dependsOn predecessors are completed
                const depsReady = td.dependsOn.every(dep => statusByTask.get(dep)?.status === 'completed');
                if (!depsReady)
                    continue;
                const alreadyClaimed = completedFilesByWt.get(declaredWt || '__default__') ?? new Set();
                const hits = [];
                for (const dirty of wt.dirtyFiles) {
                    if (td.files.some(f => repoPathsMatch(f, dirty))) {
                        const claimedByDone = [...alreadyClaimed].some(cf => repoPathsMatch(cf, dirty));
                        if (!claimedByDone)
                            hits.push(dirty);
                    }
                }
                if (hits.length) {
                    matchedTasks.push(td.id);
                    for (const h of hits)
                        matchedFiles.add(h);
                    if (!existing) {
                        statusByTask.set(td.id, { status: 'active', source: 'worktree-diff' });
                    }
                }
            }
            return {
                path: wt.path,
                name: wt.name,
                branch: wt.branch,
                isCurrent: wt.isCurrent,
                dirtyCount: wt.dirtyFiles.length,
                recentCommitCount: 0,
                matchedTasks,
                evidenceTasks,
                matchedFiles: [...matchedFiles],
                mentionedInPlan: Boolean((wt.name && planTextForMention.includes(wt.name.toLowerCase()))
                    || (wt.branch && planTextForMention.includes(wt.branch.toLowerCase()))),
            };
        });
        // Build final wave & phase items
        const waves = [];
        let totalTasks = 0;
        let completedTasks = 0;
        let activeWaveId = null;
        const phaseMap = new Map();
        for (const rw of rawWaves) {
            const items = rw.taskIds.map(tid => {
                const td = taskDefs.get(tid);
                const ev = statusByTask.get(tid);
                const status = ev?.status ?? td.planStatus ?? 'pending';
                const source = ev?.source ?? 'plan';
                return {
                    id: td.id,
                    title: td.title,
                    waveId: rw.id,
                    ...(td.phase ? { phase: td.phase } : {}),
                    status,
                    source,
                    dependsOn: td.dependsOn,
                    files: td.files,
                    ...(ev?.summaryPath ? { summaryPath: ev.summaryPath } : {}),
                    ...(ev?.completedInRunId ? { completedInRunId: ev.completedInRunId } : {}),
                    ...(ev?.verification ? { verification: ev.verification } : {}),
                };
            });
            const doneCount = items.filter(t => t.status === 'completed').length;
            const hasBlocked = items.some(t => t.status === 'blocked' || t.status === 'failed');
            const hasActive = items.some(t => t.status === 'active');
            const waveStatus = items.length > 0 && doneCount === items.length
                ? 'completed'
                : hasBlocked
                    ? 'blocked'
                    : (hasActive || doneCount > 0)
                        ? 'running'
                        : 'pending';
            if (!activeWaveId && waveStatus !== 'completed') {
                activeWaveId = rw.id;
            }
            totalTasks += items.length;
            completedTasks += doneCount;
            waves.push({
                id: rw.id,
                order: rw.order,
                name: rw.name,
                ...(rw.phase ? { phase: rw.phase } : {}),
                status: waveStatus,
                dependsOnWaves: rw.dependsOnWaves,
                completedCount: doneCount,
                totalCount: items.length,
                tasks: items,
            });
            if (rw.phase) {
                const p = phaseMap.get(rw.phase) ?? { completed: 0, total: 0, waves: 0, hasRunning: false, hasBlocked: false };
                p.completed += doneCount;
                p.total += items.length;
                p.waves += 1;
                if (waveStatus === 'running')
                    p.hasRunning = true;
                if (waveStatus === 'blocked')
                    p.hasBlocked = true;
                phaseMap.set(rw.phase, p);
            }
        }
        const phases = [...phaseMap.entries()].map(([phase, agg]) => ({
            phase,
            status: agg.total > 0 && agg.completed === agg.total
                ? 'completed'
                : agg.hasBlocked
                    ? 'blocked'
                    : agg.hasRunning
                        ? 'running'
                        : agg.completed > 0
                            ? 'partial'
                            : 'pending',
            completedCount: agg.completed,
            totalCount: agg.total,
            waveCount: agg.waves,
        }));
        const groupExecStatus = latestExecStatus
            ?? (totalTasks > 0 && completedTasks === totalTasks
                ? 'completed'
                : completedTasks > 0 || waves.some(w => w.status === 'running')
                    ? 'running'
                    : waves.some(w => w.status === 'blocked')
                        ? 'blocked'
                        : 'pending');
        groups.push({
            planRunId,
            executeRunId: latestExecRunId,
            stepIds: [],
            executionStatus: groupExecStatus,
            totalTasks,
            completedTasks,
            activeWaveId,
            waves,
            ...(phases.length ? { phases } : {}),
            ...(runSummaries.length ? { runs: runSummaries } : {}),
            worktrees: worktreeActivities,
        });
    }
    if (!groups.length)
        return empty('no_waves_parsed');
    const primary = groups[groups.length - 1];
    return {
        available: true,
        sessionId,
        planRunId: primary.planRunId,
        executeRunId: primary.executeRunId,
        ...(primary.executionStatus ? { executionStatus: primary.executionStatus } : {}),
        totalTasks: primary.totalTasks,
        completedTasks: primary.completedTasks,
        activeWaveId: primary.activeWaveId,
        waves: primary.waves,
        ...(primary.phases?.length ? { phases: primary.phases } : {}),
        ...(primary.runs?.length ? { runs: primary.runs } : {}),
        ...(groups.length > 1 ? { groups } : {}),
        worktrees: primary.worktrees,
        scannedAt: now,
    };
}
