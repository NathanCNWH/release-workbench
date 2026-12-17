import { useState } from "react";
import type { BranchMode, Release } from "./types";
import { Button, Field, Modal } from "./ui";
import VersionBranchField, { BranchModeChoice } from "./VersionBranchField";

export default function VersionEditDialog({
  release,
  registeredBranch,
  otherProjects,
  sharedLocked,
  onSave,
  onClose,
}: {
  release: Release;
  registeredBranch?: string;
  otherProjects: string[];
  sharedLocked: boolean;
  onSave: (values: {
    title: string;
    branchName?: string;
    branchMode: BranchMode;
    confirmed: boolean;
  }) => Promise<void>;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<BranchMode>(release.branchMode ?? "shared");
  const [sharedBranch, setSharedBranch] = useState(registeredBranch ?? "");
  const [projectBranch, setProjectBranch] = useState(release.branchName ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const independent = mode === "project";
  const rejoining = !independent && release.branchMode === "project";
  const branch = independent ? projectBranch : sharedBranch;
  const branchName = branch.trim();
  const required = independent || rejoining || !!registeredBranch;
  const changesOtherProjects =
    !independent &&
    !!branchName &&
    branchName !== registeredBranch &&
    otherProjects.length > 0;
  function branchHint() {
    if (independent) return "仅用于本项目的这个版本，不跟随统一分支改名。";
    if (rejoining && registeredBranch) return "保存后，本项目将重新跟随统一分支。";
    if (sharedLocked) return "已有项目发布了该版本，统一分支只读。可为本项目单独设置。";
    if (changesOtherProjects) return `将同步到 ${otherProjects.join("、")}`;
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
          if (
            changesOtherProjects &&
            !window.confirm(
              `将版本「${release.name}」的统一分支改为「${branchName}」，并同步到「${otherProjects.join("、")}」？`,
            )
          )
            return;
          setSaving(true);
          setError("");
          try {
            await onSave({
              title,
              branchName: branchName || undefined,
              branchMode: mode,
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
            serviceIds={release.serviceIds || []}
          >
            <Field label="分支名" required={required} hint={branchHint()}>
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
