import { useState } from "react";
import type { BranchMode, Release, Service } from "./types";
import { RepositoryBranchEditor, branchDraft, selectedBranches } from "./RepositoryBranches";
import { Button, Field, Modal } from "./ui";
import VersionBranchField, { BranchModeChoice } from "./VersionBranchField";

export default function VersionEditDialog({
  services,
  release,
  registeredBranch,
  otherProjects,
  sharedLocked,
  onSave,
  onClose,
}: {
  services: Service[];
  release: Release;
  registeredBranch?: string;
  otherProjects: string[];
  sharedLocked: boolean;
  onSave: (values: {
    title: string;
    branchName?: string;
    branchMode: BranchMode;
    repositoryBranches: Release["repositoryBranches"] | null;
    confirmed: boolean;
  }) => Promise<void>;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<BranchMode>(release.branchMode ?? "shared");
  const [sharedBranch, setSharedBranch] = useState(registeredBranch ?? "");
  const [projectBranch, setProjectBranch] = useState(release.branchName ?? "");
  const [draft, setDraft] = useState(() => branchDraft(release.repositoryBranches));
  const branches = selectedBranches(services, release.serviceIds ?? [], draft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const independent = mode === "project";
  const rejoining = !independent && release.branchMode === "project";
  const branch = independent ? projectBranch : sharedBranch;
  const branchName = branch.trim();
  const required = independent || rejoining || !!registeredBranch || draft.separate;
  const changesOtherProjects =
    !independent &&
    !!branchName &&
    branchName !== registeredBranch &&
    otherProjects.length > 0;
  function branchHint() {
    if (rejoining && registeredBranch) return "保存后，本项目将重新跟随统一分支。";
    if (!independent && sharedLocked) return "已有项目发布了该版本。关闭跨项目同步可单独修改统一分支。";
    if (rejoining) return "暂无统一分支，请填写新的统一分支名。";
  }
  const close = () => {
    if (!saving) onClose();
  };

  return (
    <Modal title="编辑版本" subtitle={release.name} onClose={close}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const title = String(new FormData(event.currentTarget).get("title") || "").trim();
          if (!title) return setError("请填写分支描述。");
          if (required && !branchName) return setError("请填写分支名。");
          if (changesOtherProjects && !new FormData(event.currentTarget).has("confirmSync"))
            return setError("请确认同步范围。");
          setSaving(true);
          setError("");
          try {
            await onSave({
              title,
              branchName: branchName || undefined,
              branchMode: mode,
              repositoryBranches: branches ?? null,
              confirmed: changesOtherProjects,
            });
          } catch (error) {
            setError(error instanceof Error ? error.message : "保存版本失败。");
            setSaving(false);
          }
        }}
      >
        <div className="modal-body">
          <Field label="分支描述" required>
            <input
              name="title"
              defaultValue={release.title}
              required
              maxLength={160}
              disabled={saving}
            />
          </Field>
          <BranchModeChoice
            value={mode}
            disabled={saving}
            onChange={(next) => {
              setMode(next);
              setError("");
            }}
          />
          <VersionBranchField
            projectId={release.projectId}
            branchName={branchName}
            repositoryBranches={branches}
            serviceIds={release.serviceIds || []}
          >
            <Field label="统一分支" required={required} hint={branchHint()}>
              <input
                value={branch}
                onChange={(event) =>
                  (independent ? setProjectBranch : setSharedBranch)(event.target.value)
                }
                required={required}
                readOnly={!independent && (sharedLocked || (rejoining && !!registeredBranch))}
                maxLength={160}
                disabled={saving}
              />
            </Field>
          </VersionBranchField>
          {changesOtherProjects && (
            <label className="checkbox confirm-sync" key={branchName}>
              <input type="checkbox" name="confirmSync" required disabled={saving} />
              确认将统一分支同步到「{otherProjects.join("、")}」
            </label>
          )}
          <RepositoryBranchEditor
            services={services}
            serviceIds={release.serviceIds ?? []}
            branchName={branchName}
            draft={draft}
            onChange={setDraft}
            disabled={saving}
          />
          {error && <div className="error-message" role="alert">{error}</div>}
        </div>
        <div className="modal-footer">
          <Button onClick={close} disabled={saving}>取消</Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? "保存中…" : "保存"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
