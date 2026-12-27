import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Box,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  GitBranch,
  Monitor,
  RefreshCw,
  Scale,
  Terminal,
} from 'lucide-react';
import type { GitHubRepoConfig } from '../types/cluster';
import { downloadTextFile } from '../utils/routerosGenerator';

interface DocItem {
  id: string;
  title: string;
  path: string;
  bytes: number;
  content: string;
}

interface WorkflowFile {
  path: string;
  language: string;
  bytes: number;
  content: string;
}

interface GitHubAndDocsPanelProps {
  githubRepo: GitHubRepoConfig;
  version: string;
  iteration: number;
  onUpdateGitHubRepo: (next: GitHubRepoConfig) => void;
}

function parseGitHubInput(raw: string): { owner: string; repo: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return { owner: '', repo: '' };

  let normalized = trimmed
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/^git@github\.com:/i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');

  const parts = normalized.split('/').filter(Boolean);
  if (parts.length < 2) return null;

  const owner = parts[0].replace(/[^a-zA-Z0-9._-]/g, '');
  const repo = parts[1].replace(/[^a-zA-Z0-9._-]/g, '');
  if (!owner || !repo) return null;
  return { owner, repo };
}

function sanitizeBranch(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._/-]/g, '');
  return cleaned || 'main';
}

export const GitHubAndDocsPanel: React.FC<GitHubAndDocsPanelProps> = ({
  githubRepo,
  version,
  iteration,
  onUpdateGitHubRepo,
}) => {
  const [repoInput, setRepoInput] = useState<string>(
    githubRepo.owner && githubRepo.repo ? `${githubRepo.owner}/${githubRepo.repo}` : ''
  );
  const [branchInput, setBranchInput] = useState<string>(githubRepo.branch || 'main');
  const [repoError, setRepoError] = useState<string | null>(null);
  const [savedFlag, setSavedFlag] = useState<boolean>(false);

  const [docs, setDocs] = useState<DocItem[]>([]);
  const [activeDocId, setActiveDocId] = useState<string>('changelog');
  const [workflows, setWorkflows] = useState<WorkflowFile[]>([]);
  const [activeWorkflowPath, setActiveWorkflowPath] = useState<string>(
    '.github/workflows/controller-docker.yml'
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    const formatted =
      githubRepo.owner && githubRepo.repo ? `${githubRepo.owner}/${githubRepo.repo}` : '';
    setRepoInput(formatted);
    setBranchInput(githubRepo.branch || 'main');
  }, [githubRepo.owner, githubRepo.repo, githubRepo.branch]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [docsRes, dockerRes] = await Promise.all([
        fetch('/api/controller/docs'),
        fetch('/api/controller/docker-files'),
      ]);
      if (docsRes.ok) {
        const d = (await docsRes.json()) as { documents?: DocItem[] };
        if (Array.isArray(d.documents)) {
          setDocs(d.documents);
        }
      }
      if (dockerRes.ok) {
        const f = (await dockerRes.json()) as { files?: WorkflowFile[] };
        if (Array.isArray(f.files)) {
          const wf = f.files.filter((x) => x.path.startsWith('.github/workflows/'));
          setWorkflows(wf);
          if (wf.length > 0 && !wf.some((w) => w.path === activeWorkflowPath)) {
            setActiveWorkflowPath(wf[0].path);
          }
        }
      }
    } catch {
      // ignore offline error
    } finally {
      setLoading(false);
    }
  }, [activeWorkflowPath]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveRepo = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseGitHubInput(repoInput);
    if (!parsed) {
      setRepoError('Bitte Format „owner/repo“ oder „https://github.com/owner/repo“ verwenden.');
      return;
    }
    setRepoError(null);
    onUpdateGitHubRepo({
      owner: parsed.owner,
      repo: parsed.repo,
      branch: sanitizeBranch(branchInput),
    });
    setSavedFlag(true);
    setTimeout(() => setSavedFlag(false), 2000);
  };

  const handleCopy = (key: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1800);
  };

  const hasLinkedRepo = Boolean(githubRepo.owner && githubRepo.repo);
  const repoSlug = hasLinkedRepo
    ? `${githubRepo.owner}/${githubRepo.repo}`
    : '<github-user>/stratafi-controller';
  const branch = githubRepo.branch || 'main';
  const repoUrl = hasLinkedRepo ? `https://github.com/${githubRepo.owner}/${githubRepo.repo}` : '';
  const ghcrImage = `ghcr.io/${repoSlug.toLowerCase()}:v${version}`;

  const gitPushScript = useMemo(
    () =>
      [
        `git remote remove origin 2>/dev/null || true`,
        `git remote add origin https://github.com/${repoSlug}.git`,
        `git branch -M ${branch}`,
        `git push -u origin ${branch}`,
        `git tag -a v${version} -m "StrataFi Controller v${version} (Iteration #${iteration})"`,
        `git push origin v${version}`,
      ].join('\n'),
    [repoSlug, branch, version, iteration]
  );

  const activeDoc = docs.find((d) => d.id === activeDocId) ?? docs[0] ?? null;
  const activeWorkflow =
    workflows.find((w) => w.path === activeWorkflowPath) ?? workflows[0] ?? null;

  return (
    <div className="space-y-6">
      {/* GitHub Repository Link & Planned Build Actions (Docker + Windows x64) */}
      <section className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-[#006FFF]" />
              <span>GitHub Repository & Build Actions (Controller Docker + Controller Windows)</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Verknüpft Ihr GitHub-Repository direkt mit Portainer-GHCR-Images und plant beide CI/CD-Pipelines inklusive 3-Level Audit Gate.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#006FFF] ${loading ? 'animate-spin' : ''}`} />
            <span>Aktualisieren</span>
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Repository Linking Form */}
          <form onSubmit={handleSaveRepo} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-6">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                GitHub Repository (URL oder owner/repo)
              </label>
              <input
                type="text"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="z. B. mein-org/stratafi-controller"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <div className="md:col-span-3">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Release-Branch
              </label>
              <input
                type="text"
                value={branchInput}
                onChange={(e) => setBranchInput(e.target.value)}
                placeholder="main"
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B212D] px-3 py-2 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#006FFF]"
              />
            </div>

            <div className="md:col-span-3">
              <button
                type="submit"
                className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
              >
                {savedFlag ? <Check className="w-3.5 h-3.5" /> : <GitBranch className="w-3.5 h-3.5" />}
                <span>{savedFlag ? 'Verknüpfung gespeichert' : 'Repository verknüpfen'}</span>
              </button>
            </div>
          </form>

          {repoError && (
            <div className="text-xs text-red-600 dark:text-red-400">{repoError}</div>
          )}

          {/* Direct Links when Linked */}
          {hasLinkedRepo && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {[
                { label: `github.com/${repoSlug}`, href: repoUrl },
                { label: 'Actions (Docker & Windows)', href: `${repoUrl}/actions` },
                { label: 'GHCR Packages', href: `${repoUrl}/pkgs/container/${githubRepo.repo}` },
                { label: 'Releases', href: `${repoUrl}/releases` },
              ].map((link) => (
                <a
                  key={link.label}
                  href={link.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1B212D] hover:border-[#006FFF] text-xs font-medium text-slate-800 dark:text-slate-100 transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-[#006FFF]" />
                  <span>{link.label}</span>
                </a>
              ))}
            </div>
          )}

          {/* Planned GitHub Build Actions Overview */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#171C27] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
                  <Box className="w-4 h-4 text-[#006FFF]" />
                  <span>Build Action: Controller Docker</span>
                </div>
                <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                  ubuntu-latest
                </span>
              </div>
              <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                .github/workflows/controller-docker.yml
              </div>
              <ol className="list-decimal list-inside text-xs text-slate-600 dark:text-slate-300 space-y-1">
                <li>3-Level Anti-Regression, Anti-Stub & Anti-Mockup Audit Gate</li>
                <li>Frontend (Vite) + Hardwired Server-Bundle (esbuild)</li>
                <li>
                  Multi-Arch Container (<span className="font-mono">linux/amd64, linux/arm64</span>) nach{' '}
                  <span className="font-mono break-all">{ghcrImage}</span>
                </li>
                <li>Portainer-Stack-YAML, Changelog & Third-Party Notices als Artifact</li>
              </ol>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-[#171C27] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
                  <Monitor className="w-4 h-4 text-[#006FFF]" />
                  <span>Build Action: Controller Windows x64</span>
                </div>
                <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                  windows-latest
                </span>
              </div>
              <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                .github/workflows/controller-windows.yml
              </div>
              <ol className="list-decimal list-inside text-xs text-slate-600 dark:text-slate-300 space-y-1">
                <li>3-Level Anti-Regression, Anti-Stub & Anti-Mockup Audit Gate</li>
                <li>Vite Web-UI Build & Einbettung in <span className="font-mono">vs2026/.../wwwroot</span></li>
                <li>
                  .NET 10 / VS 2026 Single-File Publish (<span className="font-mono">win-x64 .exe</span>)
                </li>
                <li>ZIP-Release + SHA-256 Checksummen + automatisches GitHub Release bei Tag <span className="font-mono">v*</span></li>
              </ol>
            </div>
          </div>

          {/* Copyable Git Remote & Release Tag Commands */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Terminal className="w-3.5 h-3.5 text-[#006FFF]" />
                <span>Git Remote verbinden & Release-Build v{version} auslösen</span>
              </div>
              <button
                type="button"
                onClick={() => handleCopy('git-push', gitPushScript)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors"
              >
                {copiedKey === 'git-push' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === 'git-push' ? 'Kopiert' : 'Befehle kopieren'}</span>
              </button>
            </div>
            <pre className="rounded-lg bg-[#11161F] text-slate-200 p-3.5 text-[11px] leading-relaxed font-mono overflow-x-auto border border-slate-800">
              {gitPushScript}
            </pre>
          </div>

          {/* Live Workflow YAML Inspector */}
          {workflows.length > 0 && (
            <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex flex-wrap items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#1B212D] gap-0.5">
                  {workflows.map((wf) => (
                    <button
                      key={wf.path}
                      type="button"
                      onClick={() => setActiveWorkflowPath(wf.path)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono transition-colors ${
                        activeWorkflow?.path === wf.path
                          ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <FileCode2 className="w-3.5 h-3.5 text-[#006FFF]" />
                      <span>{wf.path.split('/').pop()}</span>
                    </button>
                  ))}
                </div>

                {activeWorkflow && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopy(activeWorkflow.path, activeWorkflow.content)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
                    >
                      {copiedKey === activeWorkflow.path ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedKey === activeWorkflow.path ? 'Kopiert' : 'Kopieren'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextFile(
                          activeWorkflow.path.split('/').pop() ?? 'workflow.yml',
                          activeWorkflow.content
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>YAML laden</span>
                    </button>
                  </div>
                )}
              </div>

              {activeWorkflow && (
                <pre className="rounded-lg bg-[#11161F] text-slate-200 p-4 text-[11px] leading-relaxed font-mono overflow-x-auto max-h-[260px] overflow-y-auto border border-slate-800">
                  {activeWorkflow.content}
                </pre>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Changelog & Third-Party Notices Viewer */}
      <section className="bg-white dark:bg-[#131720] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-[15px] font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-[#006FFF]" />
              <span>Changelog (seit v1.0.0) & Third-Party Notices</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Vollständige Änderungshistorie aller Iterationen sowie sämtliche Open-Source-Lizenzen und Krypto-Standards (jeder Export durchläuft das 3-Level Audit Gate).
            </p>
          </div>

          {activeDoc && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleCopy(activeDoc.id, activeDoc.content)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                {copiedKey === activeDoc.id ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === activeDoc.id ? 'Kopiert' : 'Kopieren'}</span>
              </button>
              <button
                type="button"
                onClick={() => downloadTextFile(activeDoc.title, activeDoc.content)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#006FFF] hover:bg-[#005CE6] text-white text-xs font-medium transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{activeDoc.title} laden</span>
              </button>
            </div>
          )}
        </div>

        <div className="p-5 space-y-3">
          <div className="inline-flex flex-wrap items-center p-0.5 rounded-lg bg-slate-100 dark:bg-[#1B212D] gap-0.5">
            {docs.map((doc) => (
              <button
                key={doc.id}
                type="button"
                onClick={() => setActiveDocId(doc.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  activeDoc?.id === doc.id
                    ? 'bg-white dark:bg-[#273042] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {doc.id === 'third-party' ? (
                  <Scale className="w-3.5 h-3.5 text-[#006FFF]" />
                ) : (
                  <FileText className="w-3.5 h-3.5 text-[#006FFF]" />
                )}
                <span>{doc.title}</span>
                <span className="font-mono text-[10px] text-slate-400">
                  {(doc.bytes / 1024).toFixed(1)} KB
                </span>
              </button>
            ))}
          </div>

          {activeDoc ? (
            <pre className="rounded-lg bg-[#11161F] text-slate-200 p-4 text-[11.5px] leading-relaxed font-mono overflow-x-auto max-h-[380px] overflow-y-auto border border-slate-800 whitespace-pre-wrap">
              {activeDoc.content}
            </pre>
          ) : (
            <div className="text-xs text-slate-500 dark:text-slate-400 py-4">
              Dokumentation wird geladen...
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
