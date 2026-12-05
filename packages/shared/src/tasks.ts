export type TaskRow = {
  [column: string]: string | number | null;
  id: string;
  kind: string;
  title: string;
  prompt: string;
  status: string;
  project_id: string | null;
  repo: string | null;
  branch: string | null;
  gate_kind: string | null;
  gate_ref: string | null;
  result: string | null;
  created_at: number;
  updated_at: number | null;
};

export type TaskLoadedValue = string | number | null | { blob: string };
export type TaskRecord = {
  key: string;
  row: TaskRow;
  loaded: Record<string, TaskLoadedValue>;
  readOnly: string[];
};
export type TaskSnapshot = { exists: boolean; tasks: TaskRecord[]; pending: string[] };
