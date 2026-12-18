import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import type { Release, Service } from "./types";
import { RepositoryBranchEditor, branchDraft, selectedBranches } from "./RepositoryBranches";
import { Badge, Button, Empty } from "./ui";

const serviceScope = (release: Release) =>
  JSON.stringify([release.serviceIds ?? [], release.branchName, release.repositoryBranches]);

export function VersionServiceEditor({
  services,
  release,
  onSave,
  disabled,
}: {
  services: Service[];
  release: Release;
  onSave: (ids: string[], branches: Release["repositoryBranches"]) => Promise<void>;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState(release.serviceIds ?? []),
    [branches, setBranches] = useState(() => branchDraft(release.repositoryBranches)),
    [base, setBase] = useState(release),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const incoming = serviceScope(release),
    saved = serviceScope(base),
    dirty = JSON.stringify([draft, base.branchName, branches.separate ? branches.entries : null]) !== saved,
    conflicting = incoming !== saved && dirty;
  function loadLatest() {
    setDraft(release.serviceIds ?? []);
    setBranches(branchDraft(release.repositoryBranches));
    setBase(release);
    setError("");
  }
  useEffect(() => {
    if (incoming !== saved && !dirty) loadLatest();
  }, [incoming, saved, dirty]);
  return (
    <>
      {conflicting && (
        <div className="error-message" role="alert">
          版本服务或分支已在其他窗口更新。
          <Button onClick={loadLatest}>
            加载最新范围并放弃当前修改
          </Button>
        </div>
      )}
      <VersionServices
        services={services}
        selected={draft}
        onChange={setDraft}
        disabled={disabled || busy}
      />
      <div className="version-service-branch">
        统一分支 <code>{release.branchName || "未登记，请先编辑版本"}</code>
      </div>
      <RepositoryBranchEditor
        services={services}
        serviceIds={draft}
        branchName={release.branchName}
        draft={branches}
        onChange={setBranches}
        disabled={disabled || busy || !release.branchName}
      />
      <div className="version-service-save">
        <span className="muted small">
          {dirty ? "有尚未保存的服务或分支修改" : "服务和分支已保存"}
        </span>
        <Button
          variant="primary"
          disabled={disabled || busy || !dirty || conflicting}
          onClick={() => {
            const entries = selectedBranches(services, draft, branches);
            if (entries?.some((entry) => !entry.branchName)) {
              setError("请填写各仓库的分支名。");
              return;
            }
            setBusy(true);
            setError("");
            void onSave(draft, entries)
              .then(() => {
                setBranches(branchDraft(entries));
                setBase({ ...release, serviceIds: draft, repositoryBranches: entries });
              })
              .catch((e) => setError(e.message))
              .finally(() => setBusy(false));
          }}
        >
          {busy ? "正在保存…" : "保存服务和分支"}
        </Button>
      </div>
      {error && (
        <div className="error-message" role="alert">
          {error}
        </div>
      )}
    </>
  );
}

export default function VersionServices({
  services,
  selected,
  onChange,
  disabled = false,
  compact = false,
}: {
  services: Service[];
  selected: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const [query, setQuery] = useState("");
  const visible = services.filter((service) =>
    (service.name + service.repository)
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const toggle = (id: string, checked: boolean) =>
    onChange(
      services
        .filter((s) => (s.id === id ? checked : selected.includes(s.id)))
        .map((s) => s.id),
    );
  return (
    <div className={`version-services-picker ${compact ? "compact" : ""}`}>
      <div className="version-service-toolbar">
        <div className="search-input">
          <Search size={15} />
          <input
            aria-label="搜索涉及服务"
            placeholder="搜索服务名称或仓库"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div className="inline">
          <span className="muted small">
            已选 {selected.length} / {services.length}
          </span>
          <Button
            disabled={disabled}
            onClick={() => onChange(services.map((s) => s.id))}
          >
            全选
          </Button>
          <Button
            disabled={disabled || !selected.length}
            onClick={() => onChange([])}
          >
            清空
          </Button>
        </div>
      </div>
      <div className="version-services-grid">
        {visible.map((service) => (
          <label
            className={`version-service-choice ${selected.includes(service.id) ? "selected" : ""}`}
            key={service.id}
          >
            <input
              type="checkbox"
              name="serviceIds"
              value={service.id}
              checked={selected.includes(service.id)}
              disabled={disabled}
              onChange={(event) => toggle(service.id, event.target.checked)}
            />
            <span>
              <span className="inline">
                <strong>{service.name}</strong>
                <Badge tone={service.kind === "前端应用" ? "blue" : "green"}>
                  {service.kind}
                </Badge>
              </span>
              <code>{service.repository}</code>
            </span>
          </label>
        ))}
      </div>
      {!visible.length && (
        <Empty
          title={services.length ? "未找到服务" : "项目尚无服务"}
          detail={
            services.length
              ? "试试其他关键词。"
              : "可先创建版本，稍后在服务管理添加服务。"
          }
        />
      )}
    </div>
  );
}
