import type { PluginSidebarProject } from "@get-bb/plugin-sdk/app";
import { RepositoryPicker } from "@/components/inbox/repository-picker";
import { RepoRoleBranchList } from "@/components/inbox/repo-role-branch-list";
import { Field } from "@/components/ui/control";
import { Input } from "@bb-ui/input";
import { validBranchName } from "@/lib/domain/feature-materialize";
import { validFeatureSlug } from "@/lib/domain/features";

export function validateFeatureSlugError(slug: string, requiredCheck = true): string | null {
  const trimmed = slug.trim();
  if (!requiredCheck || trimmed.length === 0) return null;
  return validFeatureSlug(trimmed) ? null : "Lowercase letters, digits and single dashes.";
}

export function validateBranchMapError(
  repositories: readonly string[],
  roles: Readonly<Record<string, "worktree" | "ref">>,
  getBranch: (projectId: string) => string,
  defaultRole: "worktree" | "ref" = "worktree",
): string | null {
  const bad = repositories
    .filter((id) => (roles[id] ?? defaultRole) !== "ref")
    .map((id) => getBranch(id).trim())
    .find((v) => v.length > 0 && !validBranchName(v));
  return bad === undefined ? null : `${bad} is not a valid branch name.`;
}

export function TypeToConfirmField({
  targetName,
  value,
  disabled,
  onChange,
  onEnter,
}: {
  readonly targetName: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (next: string) => void;
  readonly onEnter: () => void;
}) {
  return (
    <Field label={`Type ${targetName} to confirm`}>
      <Input
        autoFocus
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onEnter();
          }
        }}
      />
    </Field>
  );
}

export function RepoPickAndRoleSection({
  projects,
  repositories,
  roles,
  placeholderBranch,
  disabled,
  pickerMaxHeightClass = "max-h-40",
  listMaxHeightClass = "max-h-32",
  getBranch,
  branchErrorText,
  onSelectedChange,
  onRoleChange,
  onBranchChange,
}: {
  readonly projects: readonly PluginSidebarProject[];
  readonly repositories: readonly string[];
  readonly roles: Readonly<Record<string, "worktree" | "ref">>;
  readonly placeholderBranch: string;
  readonly disabled: boolean;
  readonly pickerMaxHeightClass?: string;
  readonly listMaxHeightClass?: string;
  readonly getBranch: (projectId: string) => string;
  readonly branchErrorText: string | null;
  readonly onSelectedChange: (next: string[]) => void;
  readonly onRoleChange: (projectId: string, role: "worktree" | "ref") => void;
  readonly onBranchChange: (projectId: string, branch: string) => void;
}) {
  return (
    <div className="grid min-w-0 gap-2">
      <RepositoryPicker
        projects={projects}
        selected={repositories}
        onChange={onSelectedChange}
        disabled={disabled}
        maxHeightClassName={pickerMaxHeightClass}
      />
      <RepoRoleBranchList
        projectIds={repositories}
        projects={projects}
        roles={roles}
        getBranch={getBranch}
        placeholderBranch={placeholderBranch}
        disabled={disabled}
        listClassName={listMaxHeightClass}
        onRoleChange={onRoleChange}
        onBranchChange={onBranchChange}
      />
      {branchErrorText === null ? null : (
        <p className="text-2xs text-destructive">{branchErrorText}</p>
      )}
    </div>
  );
}
