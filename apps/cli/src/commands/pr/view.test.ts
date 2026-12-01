import { openOrPrintUrl } from "@repo/backlog-utils";
import consola from "consola";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { itOutputsJson, parseCommand } from "@repo/test-utils";

const mockClient = vi.hoisted(() => ({
  getPullRequest: vi.fn(),
}));

vi.mock("@repo/backlog-utils", () => ({
  getClient: vi.fn(() => Promise.resolve({ client: mockClient, host: "example.backlog.com" })),
  openUrl: vi.fn(),
  openOrPrintUrl: vi.fn(),
  pullRequestUrl: vi.fn(
    (host: string, project: string, repo: string, num: number) =>
      `https://${host}/git/${project}/${repo}/pullRequests/${num}`,
  ),
}));

vi.mock("backlog-js", () => import("@repo/test-utils/mock-backlog-js").then((m) => m.default));
vi.mock("consola", () => import("@repo/test-utils/mock-consola"));

const samplePullRequest = {
  id: 1,
  number: 42,
  summary: "Add feature A",
  description: "Detailed description",
  base: "main",
  branch: "feature-a",
  status: { id: 1, name: "Open" },
  assignee: { name: "Alice" },
  createdUser: { name: "Bob" },
  created: "2025-01-01T00:00:00Z",
  updated: "2025-01-02T00:00:00Z",
  mergeAt: null,
  closeAt: null,
};

describe("pr view", () => {
  it("displays pull request details", async () => {
    mockClient.getPullRequest.mockResolvedValue(samplePullRequest);

    await parseCommand(() => import("./view"), ["42", "--project", "PROJ", "--repo", "repo"]);

    expect(mockClient.getPullRequest).toHaveBeenCalledWith("PROJ", "repo", 42);
    expect(consola.log).toHaveBeenCalledWith(expect.stringContaining("#42"));
    expect(consola.log).toHaveBeenCalledWith(expect.stringContaining("Add feature A"));
    expect(consola.log).toHaveBeenCalledWith(expect.stringContaining("Open"));
    expect(consola.log).toHaveBeenCalledWith(expect.stringContaining("main"));
    expect(consola.log).toHaveBeenCalledWith(expect.stringContaining("feature-a"));
  });

  it("shows Unassigned for pull requests without assignee", async () => {
    mockClient.getPullRequest.mockResolvedValue({ ...samplePullRequest, assignee: null });

    await parseCommand(() => import("./view"), ["42", "--project", "PROJ", "--repo", "repo"]);

    expect(consola.log).toHaveBeenCalledWith(expect.stringContaining("Unassigned"));
  });

  it("displays description when present", async () => {
    mockClient.getPullRequest.mockResolvedValue(samplePullRequest);

    await parseCommand(() => import("./view"), ["42", "--project", "PROJ", "--repo", "repo"]);

    expect(consola.log).toHaveBeenCalledWith(expect.stringContaining("Description"));
    expect(consola.log).toHaveBeenCalledWith(expect.stringContaining("Detailed description"));
  });

  it("opens browser with --web flag", async () => {
    await parseCommand(
      () => import("./view"),
      ["42", "--project", "PROJ", "--repo", "repo", "--web"],
    );

    expect(openOrPrintUrl).toHaveBeenCalledWith(
      "https://example.backlog.com/git/PROJ/repo/pullRequests/42",
      false,
      consola,
    );
    expect(mockClient.getPullRequest).not.toHaveBeenCalled();
  });

  it(
    "outputs JSON when --json flag is set",
    itOutputsJson(
      () => import("./view"),
      ["42", "--project", "PROJ", "--repo", "repo", "--json"],
      "Add feature A",
      () => {
        mockClient.getPullRequest.mockResolvedValue(samplePullRequest);
      },
    ),
  );

  it("handles null createdUser gracefully", async () => {
    mockClient.getPullRequest.mockResolvedValue({ ...samplePullRequest, createdUser: null });

    await parseCommand(() => import("./view"), ["42", "--project", "PROJ", "--repo", "repo"]);

    expect(consola.log).toHaveBeenCalledWith(expect.stringContaining("Unknown"));
  });

  it("handles null mergeAt and closeAt gracefully", async () => {
    mockClient.getPullRequest.mockResolvedValue({
      ...samplePullRequest,
      mergeAt: null,
      closeAt: null,
    });

    await parseCommand(() => import("./view"), ["42", "--project", "PROJ", "--repo", "repo"]);

    expect(consola.log).toHaveBeenCalledWith(expect.stringContaining("#42"));
    const allCalls = vi.mocked(consola.log).mock.calls.map((c) => String(c[0]));
    expect(allCalls.every((c) => !c.includes("Merged at"))).toBe(true);
    expect(allCalls.every((c) => !c.includes("Closed at"))).toBe(true);
  });
});

const mergedPullRequest = {
  ...samplePullRequest,
  status: { id: 3, name: "Merged" },
  updated: "2026-11-29T09:58:13Z",
  mergeAt: "2026-11-29T09:58:13Z",
  closeAt: "2026-11-29T09:58:13Z",
};

const closedPullRequest = {
  ...samplePullRequest,
  status: { id: 2, name: "Closed" },
  updated: "2025-01-03T00:00:00Z",
  closeAt: "2025-01-03T00:00:00Z",
};

const waitForMerge = async (extraArgs: string[]): Promise<unknown> => {
  const settled = parseCommand(
    () => import("./view"),
    ["42", "--project", "PROJ", "--repo", "repo", "--wait-merged", ...extraArgs],
  ).then(
    () => undefined,
    (error: unknown) => error,
  );
  await vi.runAllTimersAsync();
  return settled;
};

describe("pr view --wait-merged", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the pull request again until Backlog reports it merged", async () => {
    mockClient.getPullRequest
      .mockResolvedValueOnce(samplePullRequest)
      .mockResolvedValueOnce(mergedPullRequest);

    const error = await waitForMerge([]);

    expect(error).toBeUndefined();
    expect(mockClient.getPullRequest).toHaveBeenCalledTimes(2);
    expect(consola.log).toHaveBeenCalledWith(expect.stringContaining("Merged"));
    const statusLines = vi
      .mocked(consola.log)
      .mock.calls.map((c) => String(c[0]))
      .filter((line) => line.includes("Open"));
    expect(statusLines).toHaveLength(0);
  });

  it("fails with a timeout message when the pull request is still open at the deadline", async () => {
    mockClient.getPullRequest.mockResolvedValue(samplePullRequest);

    const error = await waitForMerge(["--timeout", "10"]);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "Pull request #42 is still Open after 10 seconds. Check that the merge commit is on the remote base branch.",
    );
    expect(consola.log).toHaveBeenCalledWith(expect.stringContaining("Open"));
  });

  it("stops at once when the pull request was closed without merging", async () => {
    mockClient.getPullRequest.mockResolvedValue(closedPullRequest);

    const error = await waitForMerge([]);

    expect((error as Error).message).toBe("Pull request #42 was closed without merging.");
    expect(mockClient.getPullRequest).toHaveBeenCalledTimes(1);
  });
});
