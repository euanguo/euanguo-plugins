import type {
  ExperimentalCodeFenceRendererProps,
  PluginMessageDirectiveProps,
} from "@get-bb/plugin-sdk/app";
import { Badge } from "@bb-ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@bb-ui/card";
import { Pill } from "@bb-ui/pill";
import {
  parseStewardCardDirective,
  parseStewardCardFence,
} from "../lib/domain/card.ts";
import type { StewardCardPayload } from "../lib/domain/types.ts";

function StewardCardView({ card }: { readonly card: StewardCardPayload }) {
  return (
    <Card className="my-2">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-sm font-medium">{card.title}</CardTitle>
          {card.status ? <Badge variant="secondary">{card.status}</Badge> : null}
        </div>
        {card.kind ? (
          <CardDescription>{card.kind}</CardDescription>
        ) : null}
      </CardHeader>
      {card.summary || card.actions.length > 0 ? (
        <CardContent className="space-y-2 pt-0">
          {card.summary ? (
            <p className="text-sm text-muted-foreground">{card.summary}</p>
          ) : null}
          {card.actions.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {card.actions.map((action) => (
                <Pill
                  key={action.id}
                  variant={action.style === "destructive" ? "destructive" : "outline"}
                  size="sm"
                >
                  {action.label}
                </Pill>
              ))}
            </div>
          ) : null}
        </CardContent>
      ) : null}
    </Card>
  );
}

export function StewardCardFenceShell({
  code,
  status,
  Original,
}: ExperimentalCodeFenceRendererProps) {
  if (status === "streaming") {
    return <Original />;
  }
  const parsed = parseStewardCardFence(code);
  if (!parsed) {
    return <Original />;
  }
  return <StewardCardView card={parsed} />;
}

export function StewardCardDirectiveShell({
  attributes,
  source,
}: PluginMessageDirectiveProps) {
  const parsed = parseStewardCardDirective(attributes);
  if (!parsed) {
    return <span className="text-xs text-muted-foreground">{source}</span>;
  }
  return <StewardCardView card={parsed} />;
}
