import type { BrokenObjective, Objective } from "./objectives";
import type { IssueModule, ModuleEntry } from "./issues";
import type { Project } from "./project";

export type FileSize = { files: number; bytes: number };
export interface ObjectiveStorage {
  list(): Array<Objective | BrokenObjective>;
  get(id: string): Objective | undefined;
  write(objective: Objective): void;
  remove(id: string): void;
  sizes(): Record<"board" | "archive", FileSize>;
  watch(onChange: () => void): void;
  close(): void;
}

export interface IssueStorage {
  list(): ModuleEntry[];
  size(): FileSize;
  get(id: string): IssueModule | undefined;
  write(module: IssueModule): void;
  writeAll(modules: IssueModule[]): void;
  remove(id: string): void;
  allocate(taken: Iterable<string>, day?: Date): string;
  reserve(ids: Iterable<string>): void;
  watch(onChange: () => void): void;
  close(): void;
}

export interface ProjectRecords {
  list(): Project[];
  get(id: string): Project | undefined;
  notesDir(id: string): string;
  create(
    name: string,
    root: string,
    options?: Pick<Project, "hostId" | "taskProject" | "leadWorkspaceId">,
  ): Project;
  save(project: Project): void;
  remove(id: string): void;
}
