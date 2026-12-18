export function gitLabRepository(address: string) {
  try {
    const scp = address.match(/^([^@\s/:]+@[^/\s:]+):([^/\s].*)$/);
    const url = new URL(scp ? "ssh://" + scp[1] + "/" + scp[2] : address);
    const http = ["http:", "https:"].includes(url.protocol);
    if ((!http && !["git:", "ssh:"].includes(url.protocol)) ||
        (http && url.username) || url.password || url.search || url.hash)
      return null;
    const parts = url.pathname.replace(/^\/|\/$/g, "").replace(/\.git$/i, "")
      .split("/").map(decodeURIComponent);
    if (parts.length < 2 || parts.some((part) => !part || part === "." ||
        part === ".." || /[/\\\u0000-\u001f\u007f]/.test(part)))
      return null;
    const host = (http ? url.host : url.hostname).toLowerCase();
    if (!host) return null;
    const apiAddress = http ? url.origin : "https://" + host;
    return {
      key: host + "/" + parts.map(encodeURIComponent).join("/"),
      host, apiAddress, projectPath: parts.join("/"),
      credentialUrl: http ? url : new URL(url.pathname, apiAddress),
    };
  } catch {
    return null;
  }
}

export interface RepositoryBranch {
  repository: string;
  branchName: string;
}

export function repositoryKey(address: string) {
  return gitLabRepository(address)?.key ?? address;
}

export function branchOverrides(entries: RepositoryBranch[] = []) {
  return new Map(entries.map((item) => [repositoryKey(item.repository), item.branchName]));
}

type Service = { id: string; name: string; repository: string };
type Version = {
  serviceIds?: string[];
  branchName?: string;
  repositoryBranches?: RepositoryBranch[];
};

// Group by the same identity GitLab uses, preserving the project's service order.
export function versionRepositories(services: Service[], version: Version) {
  const selected = new Set(version.serviceIds);
  const branches = branchOverrides(version.repositoryBranches);
  const groups = new Map<string, {
    repositoryKey: string;
    repository: string;
    services: string[];
    branchName: string;
    overridden: boolean;
  }>();
  for (const service of services) {
    if (!selected.has(service.id)) continue;
    const key = repositoryKey(service.repository);
    const existing = groups.get(key);
    if (existing) existing.services.push(service.name);
    else groups.set(key, {
      repositoryKey: key,
      repository: service.repository,
      services: [service.name],
      branchName: branches.get(key) ?? version.branchName ?? "",
      overridden: branches.has(key),
    });
  }
  return [...groups.values()];
}
