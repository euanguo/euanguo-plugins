/**
 * Settings editors, re-exported so the settings section has one import site.
 * The cascade editor and the policy editor live apart because each owns a
 * different physical truth: `wh_config` profiles and per-project policy.
 */

export { ProfilesEditor } from "./ProfileEditor.tsx";
export { PolicyEditor } from "./PolicyEditor.tsx";
