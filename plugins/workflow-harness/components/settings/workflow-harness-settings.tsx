import { Badge } from "@bb-ui/badge";
import {
  SettingsDetailRow,
  SettingsRowList,
  SettingsSection,
} from "@bb-ui/settings-section";
import type { PluginSettingsSectionProps } from "@get-bb/plugin-sdk/app";

const GATES = [
  {
    label: "单文件硬上限",
    value: "≤ 500 行（零豁免）",
  },
  {
    label: "核心分区预算",
    value: "lib · kernel · server · components · 入口壳 ≤ 16,000 行",
  },
  {
    label: "宿主分区预算",
    value: "host/ ≤ 6,000 行",
  },
  {
    label: "生产代码总量",
    value: "≤ 22,000 行",
  },
] as const;

export function WorkflowHarnessSettingsSection(
  _props: PluginSettingsSectionProps,
) {
  return (
    <SettingsSection
      title="结构与边界门禁"
      description="两条永久门禁随每次 npm run check 执行。M0 只读展示，运行参数与策略在后续里程碑开放。"
    >
      <SettingsRowList>
        {GATES.map((gate) => (
          <SettingsDetailRow key={gate.label} label={gate.label}>
            <Badge variant="outline">{gate.value}</Badge>
          </SettingsDetailRow>
        ))}
      </SettingsRowList>
    </SettingsSection>
  );
}
