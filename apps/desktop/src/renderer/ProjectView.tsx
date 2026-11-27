import type { Project } from './data.ts';

export function ProjectView({ project }: { project: Project }) {
  return (
    <section>
      <h1>{project.name}</h1>
      <p className="muted">{project.base_url}</p>
    </section>
  );
}
