import type { ResearchStore } from "./ports.ts";
export function materialSummary(store: ResearchStore, projectId: string) {
  const materials = store.projectMaterials(projectId);
  return materials.map((material) => {
    const transcripts = store
      .transcriptsForVideo(material.videoId)
      .slice(0, 2)
      .map((t) => ({
        id: t.id,
        version: t.version,
        source: t.source,
        timing: t.timing,
        textLength: t.text.length,
        text: t.text.slice(0, 6000),
      }));
    const hookAnalyses = store.analysesForVideo(material.videoId).map((a) => ({
      id: a.id,
      version: a.version,
      promptVersion: a.promptVersion,
      headline: (a.report as any)?.headline || "",
    }));
    const fullAnalyses = store
      .fullAnalysesForVideo(material.videoId)
      .map((a) => ({
        id: a.id,
        version: a.version,
        promptVersion: a.promptVersion,
        topic: (a.report as any)?.overview?.topic || "",
      }));
    return {
      videoId: material.videoId,
      title: material.video?.title || "",
      authorName: material.video?.authorName || "",
      transcripts,
      hookAnalyses,
      fullAnalyses,
    };
  });
}

export function projectContext(store: ResearchStore, projectId: string) {
  const project = store.getProject(projectId);
  const briefs = store.briefsForProject(projectId).map((b) => ({
    id: b.id,
    version: b.version,
    status: b.status,
    content: b.content,
  }));
  const outlines = store.outlinesForProject(projectId).map((o) => ({
    id: o.id,
    version: o.version,
    status: o.status,
    briefId: o.briefId,
    content: o.content,
  }));
  const scripts = store.scriptVersionsForProject(projectId).map((s) => ({
    id: s.id,
    version: s.version,
    source: s.source,
    content: s.content,
  }));
  const comparisons = store
    .comparisonsForProject(projectId)
    .map((c) => ({ id: c.id, version: c.version, title: c.title }));
  return {
    project: project
      ? { id: project.id, title: project.title, goal: project.goal }
      : null,
    materials: materialSummary(store, projectId),
    briefs,
    outlines,
    scripts,
    comparisons,
  };
}
