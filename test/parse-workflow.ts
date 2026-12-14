import { parse as parseYaml } from 'yaml';

/** Workflow model: a workflow file is YAML, read as this shape. */
type Step = {
  name?: string;
  'continue-on-error'?: boolean;
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
};
type Job = {
  name?: string;
  uses?: string;
  if?: string;
  needs?: string | string[];
  outputs?: Record<string, string>;
  environment?: unknown;
  permissions?: unknown;
  strategy?: { matrix?: { include?: Record<string, string>[] } };
  steps?: Step[];
};
export type Workflow = {
  on?: unknown;
  permissions?: unknown;
  jobs?: Record<string, Job>;
};

/** Parses the text of one workflow file into the model above. */
export function parseWorkflow(text: string): Workflow {
  return parseYaml(text) as Workflow;
}
