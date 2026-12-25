import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Alert, AlertDescription, AlertTitle } from "@bb-ui/alert";
import { Button } from "@bb-ui/button";
import {
  SettingsList,
  SettingsListItem,
  SettingsSection,
} from "@bb-ui/settings-section";
import { Skeleton } from "@bb-ui/skeleton";
import { useStewardsList } from "../../hooks/use-steward-data.ts";
import { buildStewardSubPath } from "../../lib/ui/route.ts";

export function StewardPluginSettings() {
  const { stewards, loading, error } = useStewardsList();
  const navigate = useBbNavigate();

  return (
    <div className="space-y-4">
      <SettingsSection
        title="Steward Runtime"
        description="Persistent file-backed stewards with hold: user home environments, CAS memory, six-state items, and hidden chat sessions."
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => navigate.toPluginPanel("steward")}
          >
            Open Steward
          </Button>
        }
      >
        {loading ? (
          <Skeleton className="h-16 w-full" />
        ) : error ? (
          <Alert variant="destructive">
            <AlertTitle>Error loading stewards</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : (
          <SettingsList label="Configured stewards">
            {stewards.length === 0 ? (
              <SettingsListItem
                title="No stewards configured"
                description="Open the Steward panel to create one from scratch or a built-in template."
              />
            ) : (
              stewards.map(({ steward, now }) => (
                <SettingsListItem
                  key={steward.id}
                  title={steward.name}
                  badge={steward.paused ? "paused" : steward.firstRunState}
                  meta={[`${steward.providerId}/${steward.model}`, now.headline]}
                  description={steward.homePath ?? "No home path assigned"}
                  control={
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        navigate.toPluginPanel("steward", {
                          subPath: buildStewardSubPath({ slug: steward.slug }),
                        })
                      }
                    >
                      Open
                    </Button>
                  }
                />
              ))
            )}
          </SettingsList>
        )}
      </SettingsSection>
    </div>
  );
}
