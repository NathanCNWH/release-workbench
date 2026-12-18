import { Copy } from "lucide-react";
import { repositoryKey, versionRepositories, type RepositoryBranch } from "../shared/repositories.ts";
import type { Release, Service } from "./types";

export function branchDraft(entries?: RepositoryBranch[]) {
  return { separate: !!entries, entries: entries ?? [] };
}
type Draft = ReturnType<typeof branchDraft>;

// Keep unselected rows in the form until save so toggling a service cannot erase its draft.
export function selectedBranches(services: Service[], serviceIds: string[], draft: Draft) {
  if (!draft.separate) return undefined;
  return versionRepositories(services, { serviceIds, repositoryBranches: draft.entries })
    .filter((row) => row.overridden)
    .map(({ repository, branchName }) => ({ repository, branchName: branchName.trim() }));
}

export function RepositoryBranchEditor({
  services, serviceIds, branchName, draft, onChange, disabled,
}: {
  services: Service[];
  serviceIds: string[];
  branchName?: string;
  draft: Draft;
  onChange: (value: Draft) => void;
  disabled?: boolean;
}) {
  const rows = versionRepositories(services, {
    serviceIds, branchName, repositoryBranches: draft.entries,
  });
  const selected = new Set(rows.map((row) => row.repositoryKey));
  const removed = draft.entries.filter(
    (entry) => !draft.separate || !selected.has(repositoryKey(entry.repository)),
  );
  function change(repository: string, value?: string) {
    const key = repositoryKey(repository);
    const entries = draft.entries.filter((item) => repositoryKey(item.repository) !== key);
    if (value !== undefined) entries.push({ repository, branchName: value });
    onChange({ separate: true, entries });
  }

  return (
    <section className="repo-branches" aria-label="仓库分支设置">
      <label className="checkbox">
        <input
          type="checkbox"
          disabled={disabled}
          checked={draft.separate}
          onChange={(event) => onChange({ ...draft, separate: event.target.checked })}
        />
        按仓库分别设置
        <span>{rows.length} 个仓库</span>
      </label>
      {draft.separate && (
        rows.length ? (
          <div className="repo-branch-rows">
            {rows.map((row) => (
              <div className="repo-branch-row" key={row.repositoryKey}>
                <div className="repo-branch-name" title={row.repository}>
                  <strong>{row.services.join("、")}</strong>
                  <small>{row.repositoryKey}</small>
                </div>
                <div className="field">
                  <input
                    aria-label={row.services.join("、") + " 的分支名"}
                    value={row.branchName}
                    onChange={(event) => change(row.repository, event.target.value)}
                    placeholder="填写 Git 分支名"
                    required
                    disabled={disabled}
                    maxLength={160}
                  />
                  {row.overridden ? (
                    <button
                      type="button"
                      className="text-button"
                      disabled={disabled}
                      aria-label={row.services.join("、") + " 恢复跟随统一分支"}
                      onClick={() => change(row.repository)}
                    >
                      恢复跟随
                    </button>
                  ) : <small>跟随统一分支</small>}
                </div>
              </div>
            ))}
          </div>
        ) : <p className="muted small">请先在「涉及服务」勾选仓库对应的服务。</p>
      )}
      {removed.length > 0 && (
        <div className="repo-branch-warning" role="status">
          保存后将取消以下仓库的单独设置
          {removed.map((entry) => (
            <div key={entry.repository}>{repositoryKey(entry.repository)} · {entry.branchName}</div>
          ))}
        </div>
      )}
    </section>
  );
}

export function BranchSummary({ release, services, onCopy }: {
  release: Release;
  services: Service[];
  onCopy: (value: string) => void;
}) {
  if (!release.branchName) return <span className="muted">未登记</span>;
  const rows = release.repositoryBranches && versionRepositories(services, release);
  function copyButton(branch: string, name = "") {
    return (
      <button
        type="button"
        className="branch-name-copy"
        title="点击复制分支名"
        aria-label={`复制${name}分支名 ${branch}`}
        onClick={() => onCopy(branch)}
      >
        <code>{branch}</code>
        <Copy size={13} aria-hidden="true" />
      </button>
    );
  }
  if (!rows?.length) return copyButton(release.branchName);
  const content = (
    <span className="repo-branch-summary">
      {rows.map((row) => (
        <span key={row.repositoryKey}>
          <span title={row.repository}>{row.services.join("、")}</span>
          {copyButton(row.branchName, row.services.join("、"))}
        </span>
      ))}
    </span>
  );
  return rows.length > 3 ? (
    <details className="repo-branch-details">
      <summary>查看 {rows.length} 个仓库分支</summary>
      {content}
    </details>
  ) : content;
}
