/**
 * template.ts — 读取 wiki/schema.md 与 wiki/purpose.md 作为抽取模板（FR-4b）。
 *
 * 这两个文件让用户/调用方自定义"这个 wiki 想抽什么、怎么组织"：
 *   - purpose.md：声明 wiki 的目标领域与用途。
 *   - schema.md：声明抽取偏好（想要哪些页面类型、关注字段、命名/语言约定）。
 *
 * ingest 时把它们「原样拼进 system prompt」（不强制机器解析骨架，容错）。
 * 为空/不存在时用领域中立的默认骨架兜底，保证开箱即用。
 *
 * 注意：init 已存在的默认文件（manager.initWikiProject）可能只是空壳
 * （如仅 `# Wiki Schema\n\nDefine ... here.`），这类视为"无有效内容"，用默认。
 */
export interface WikiTemplate {
    /** purpose.md 的有效正文（去 frontmatter），无则为默认。 */
    purpose: string;
    /** schema.md 的有效正文（去 frontmatter），无则为默认。 */
    schema: string;
    /** 是否使用了用户自定义内容（用于日志/调试）。 */
    customized: boolean;
}
/** Default purpose — software engineering knowledge base. */
export declare const DEFAULT_PURPOSE = "This knowledge base accumulates and organizes engineering knowledge of software systems,\nincluding system architecture, module design, data flow, deployment models, permission models, etc.\nBy ingesting requirement documents, architecture designs, meeting notes, RFCs, technical decisions and other\nsource documents, it builds a structured, cross-referenced knowledge graph to help team members quickly\nunderstand the system landscape and the rationale behind design decisions.";
/** Default schema skeleton — software engineering knowledge base. */
export declare const DEFAULT_SCHEMA = "# Page types\n- entity \u2014 a concrete component or role in the system; must declare a kind field\n- concept \u2014 an abstract design idea (system architecture, module boundaries, data flow, deployment model, permission model, evaluation framework, etc.)\n- source \u2014 one summary page per ingested source document; must declare a source_type field\nOther types (comparison, synthesis, etc.) may be created as needed.\n\n# Fields / sections per type\n- entity:\n    - kind: module | service | platform | external_system | user_role | other (required)\n    - definition: responsibility / purpose\n    - key attributes: key properties\n    - relationships: relationships to other entities\n- concept:\n    - definition: concept definition\n    - significance: importance / role\n    - related entities: associated entities\n    - common topics: system architecture, module boundaries, data flow, deployment model, permission model, evaluation framework\n- source:\n    - source_type: requirement | architecture | meeting | rfc | decision | other (required)\n    - source document summary\n- Use OKF sections where applicable: # Schema / # Examples / # Citations\n\n# Naming & language\n- slug: lowercase, spaces\u2192hyphens\n- Output language: follow the source document \u2014 do not switch";
/**
 * 加载抽取模板。存在且有实质内容则用用户的；否则用领域中立默认。
 */
export declare function loadTemplate(projectPath: string): WikiTemplate;
