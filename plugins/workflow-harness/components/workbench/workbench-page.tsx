import { Badge } from "@bb-ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@bb-ui/card";
import type { PluginNavPanelProps } from "@get-bb/plugin-sdk/app";

/** What M0 already guarantees, stated the same way the gate scripts enforce it. */
const FOUNDATIONS = [
  {
    title: "结构墙",
    body: "任意生产文件不得超过 500 行，零豁免；核心、宿主与总量分区收紧。",
  },
  {
    title: "四层依赖",
    body: "lib → kernel → host / server → components 单向依赖，禁止反向与跨层。",
  },
  {
    title: "零循环",
    body: "全插件生产代码静态 import 图必须无环，含入口壳文件。",
  },
] as const;

export function WorkflowHarnessPage({ subPath }: PluginNavPanelProps) {
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 p-6">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold text-foreground">
          Workflow Harness
        </h1>
        <Badge variant="secondary">M0 · 反腐蚀地基</Badge>
      </header>
      <p className="text-xs leading-5 text-muted-foreground">
        声明式工作流图的执行底座。当前里程碑只交付可构建的插件骨架与两条永久门禁：
        结构墙锁定单文件体量，边界墙锁定依赖方向。
      </p>
      <div className="grid gap-3 @min-[48rem]:grid-cols-3">
        {FOUNDATIONS.map((item) => (
          <Card key={item.title}>
            <CardHeader>
              <CardTitle>{item.title}</CardTitle>
              <CardDescription>{item.body}</CardDescription>
            </CardHeader>
            <CardContent>
              <Badge variant="outline">npm run lint:boundaries</Badge>
            </CardContent>
          </Card>
        ))}
      </div>
      {subPath ? (
        <p className="text-xs text-subtle-foreground">
          没有与 “{subPath}” 匹配的流程视图；里程碑 M0 尚未提供运行视图。
        </p>
      ) : null}
    </div>
  );
}
