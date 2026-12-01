import { type Entity, getPullRequest } from "backlog-js";
import { getClient, openOrPrintUrl, pullRequestUrl } from "@repo/backlog-utils";
import {
  formatDate,
  outputResult,
  parseArg,
  printDefinitionList,
  UserError,
  vInteger,
} from "@repo/cli-utils";
import { Option } from "commander";
import consola from "consola";
import * as v from "valibot";
import { BeeCommand, ENV_AUTH, ENV_PROJECT, ENV_REPO } from "../../lib/bee-command";
import * as opt from "../../lib/common-options";
import { resolveOptions } from "../../lib/required-option";

const PR_STATUS_CLOSED = 2;
const PR_STATUS_MERGED = 3;
const WAIT_INTERVAL_MS = 3000;
const DEFAULT_WAIT_SECONDS = 60;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const readUntilSettled = async (
  read: () => Promise<Entity.PullRequest.PullRequest>,
  timeoutSeconds: number,
): Promise<Entity.PullRequest.PullRequest> => {
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const pullRequest = await read();
    const settled = [PR_STATUS_CLOSED, PR_STATUS_MERGED].includes(pullRequest.status.id);
    const remaining = deadline - Date.now();
    if (settled || remaining <= 0) {
      return pullRequest;
    }
    await sleep(Math.min(WAIT_INTERVAL_MS, remaining));
  }
};

const view = new BeeCommand("view")
  .summary("View a pull request")
  .description(
    `Use \`--web\` to open in the browser.

Use \`--wait-merged\` after merging the pull request branch with Git: Backlog can report the pull request as Open for a short time after the push. The command reads the pull request every 3 seconds until it is Merged, then prints it. It exits with an error when the pull request is closed without merging, or when it is still open after \`--timeout\` seconds.`,
  )
  .argument("<number>", "Pull request number")
  .addOption(opt.project())
  .addOption(opt.repo())
  .addOption(opt.web("pull request"))
  .addOption(opt.noBrowser())
  .addOption(
    new Option("--wait-merged", "Wait until the pull request is merged").conflicts([
      "web",
      "browser",
    ]),
  )
  .option(
    "--timeout <seconds>",
    `Seconds to wait with --wait-merged (default: ${DEFAULT_WAIT_SECONDS})`,
  )
  .addOption(opt.json())
  .addOption(opt.space())
  .envVars([...ENV_AUTH, ENV_PROJECT, ENV_REPO])
  .examples([
    { description: "View pull request details", command: "bee pr view 42 -p PROJECT -R repo" },
    {
      description: "Open pull request in browser",
      command: "bee pr view 42 -p PROJECT -R repo --web",
    },
    { description: "Output as JSON", command: "bee pr view 42 -p PROJECT -R repo --json" },
    {
      description: "Wait up to 2 minutes for a branch merged with Git to show as Merged",
      command: "bee pr view 42 -p PROJECT -R repo --wait-merged --timeout 120",
    },
  ])
  .action(async (number, opts, cmd) => {
    await resolveOptions(cmd);
    const { client, host } = await getClient(opts.space);

    const prNumber = parseArg(vInteger, number, "number");
    const timeoutSeconds =
      parseArg(v.optional(v.pipe(vInteger, v.minValue(0))), opts.timeout, "--timeout") ??
      DEFAULT_WAIT_SECONDS;

    if (opts.web || opts.browser === false) {
      const url = pullRequestUrl(host, opts.project, opts.repo, prNumber);
      await openOrPrintUrl(url, opts.browser === false, consola);
      return;
    }

    const read = () => getPullRequest(client, opts.project, opts.repo, prNumber);
    const pullRequest = opts.waitMerged
      ? await readUntilSettled(read, timeoutSeconds)
      : await read();

    const json = opts.json === true ? "" : opts.json;
    outputResult(pullRequest, { json }, (data) => {
      consola.log("");
      consola.log(`  #${data.number}: ${data.summary}`);
      consola.log("");
      printDefinitionList([
        ["Status", data.status.name],
        ["Base", data.base],
        ["Head", data.branch],
        ["Assignee", data.assignee?.name ?? "Unassigned"],
        ["Created by", data.createdUser?.name ?? "Unknown"],
        ["Created", formatDate(data.created)],
        ["Updated", formatDate(data.updated)],
        ["Merged at", data.mergeAt ? formatDate(data.mergeAt) : undefined],
        ["Closed at", data.closeAt ? formatDate(data.closeAt) : undefined],
      ]);

      if (data.description) {
        consola.log("");
        consola.log("  Description:");
        consola.log(
          data.description
            .split("\n")
            .map((line) => `    ${line}`)
            .join("\n"),
        );
      }

      consola.log("");
    });

    if (!opts.waitMerged || pullRequest.status.id === PR_STATUS_MERGED) {
      return;
    }
    if (pullRequest.status.id === PR_STATUS_CLOSED) {
      throw new UserError(`Pull request #${prNumber} was closed without merging.`);
    }
    throw new UserError(
      `Pull request #${prNumber} is still ${pullRequest.status.name} after ${timeoutSeconds} seconds. Check that the merge commit is on the remote base branch.`,
    );
  });

export default view;
