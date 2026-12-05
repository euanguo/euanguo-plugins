import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { writeJsonAtomic } from 'self-evolving-workflow';

/**
 * 自定义 Evolve 导出器模板：复制到 `<project>/.evolve/exporters/<name>.mjs`
 * 并通过 `evolve kb export --target <name>` 调用。
 */
export default {
  name: 'custom-webhook-or-bundle',
  description: 'Template extensible exporter consuming evolve-kb-export/1.0 IR',

  /**
   * @param {import('self-evolving-workflow').KnowledgeExportBundle} bundle
   * @param {import('self-evolving-workflow').KnowledgeExportContext} context
   * @returns {Promise<import('self-evolving-workflow').ExportRunReport>}
   */
  async export(bundle, context) {
    const outFile = resolve(context.out ?? join(context.root, '.evolve', 'exports', `${this.name}.json`));
    const actions = bundle.entries.map(entry => ({
      local_id: entry.local_id,
      id: entry.id,
      title: entry.title,
      action: entry.status === 'deprecated' ? 'archive' : 'create',
      external_id: outFile,
    }));

    if (!context.dryRun) {
      mkdirSync(dirname(outFile), { recursive: true });
      writeJsonAtomic(outFile, {
        exported_at: bundle.exported_at,
        hotspots: bundle.analytics.queries.top_queries,
        zero_hit_queries: bundle.analytics.queries.zero_hit_queries,
        entries: bundle.entries.map(entry => ({
          id: entry.local_id,
          title: entry.title,
          kind: entry.kind,
          status: entry.status,
          hits: entry.usage.search_hits,
          freshness: entry.usage.freshness,
          superseded_by: entry.superseded_by ?? null,
          content: entry.content,
        })),
      });
    }

    return {
      schema_version: 'evolve-kb-export-report/1.0',
      target: this.name,
      target_profile: context.targetProfile || `${this.name}:${outFile}`,
      dry_run: context.dryRun,
      exported_at: bundle.exported_at,
      summary: {
        total: actions.length,
        created: actions.filter(a => a.action === 'create').length,
        updated_content: 0,
        updated_props: 0,
        archived: actions.filter(a => a.action === 'archive').length,
        skipped: 0,
        errors: 0,
      },
      target_location: outFile,
      actions,
    };
  },
};
