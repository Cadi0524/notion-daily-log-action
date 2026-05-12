import * as core from "@actions/core";
import * as github from "@actions/github";
import { Client } from "@notionhq/client";
import type {
  BlockObjectRequest,
  BlockObjectRequestWithoutChildren,
  PageObjectResponse,
  QueryDatabaseParameters,
} from "@notionhq/client/build/src/api-endpoints";

const AUTO_COMMIT_LOG_TOGGLE_TITLE = "AUTO_COMMIT_LOG";
const COMMIT_SECTION_HEADING = "오늘 한 커밋 내용";

type PushCommit = {
  id: string;
  message: string;
  timestamp: string;
};

type GroupedCommit = {
  businessDate: string;
  commit: PushCommit;
};

type ActionInputs = {
  notionToken: string;
  notionDatabaseId: string;
  timezone: string;
  cutoffHour: number;
  titlePropertyName: string;
  datePropertyName: string;
  commitCountPropertyName: string;
  caseStudyPropertyName: string;
};

type NotionPageContext = {
  page: PageObjectResponse;
  toggleBlockId: string;
};

type RichTextItem = {
  type: "text";
  text: {
    content: string;
    link?: {
      url: string;
    } | null;
  };
};

function getInputs(): ActionInputs {
  const cutoffHour = Number.parseInt(core.getInput("cutoff-hour", { required: true }), 10);
  if (Number.isNaN(cutoffHour) || cutoffHour < 0 || cutoffHour > 23) {
    throw new Error(`Invalid cutoff-hour: "${core.getInput("cutoff-hour")}". Expected an integer between 0 and 23.`);
  }

  return {
    notionToken: core.getInput("notion-token", { required: true }),
    notionDatabaseId: core.getInput("notion-database-id", { required: true }),
    timezone: core.getInput("timezone", { required: true }),
    cutoffHour,
    titlePropertyName: core.getInput("title-property-name", { required: true }),
    datePropertyName: core.getInput("date-property-name", { required: true }),
    commitCountPropertyName: core.getInput("commit-count-property-name", { required: true }),
    caseStudyPropertyName: core.getInput("case-study-property-name", { required: true }),
  };
}

function getPushCommits(): PushCommit[] {
  if (github.context.eventName !== "push") {
    core.warning(`This action only processes push events. Current event: ${github.context.eventName}`);
    return [];
  }

  const payload = github.context.payload as { commits?: PushCommit[] };
  const commits = payload.commits ?? [];

  return commits
    .filter((commit) => commit.id && commit.timestamp)
    .map((commit) => ({
      id: commit.id,
      message: commit.message ?? "",
      timestamp: commit.timestamp,
    }));
}

function getZonedDateParts(timestamp: string, timezone: string): { year: number; month: number; day: number; hour: number } {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid commit timestamp: "${timestamp}"`);
  }

  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const read = (type: string): number => {
    const value = parts.find((part) => part.type === type)?.value;
    if (!value) {
      throw new Error(`Failed to resolve ${type} for timestamp "${timestamp}" in timezone "${timezone}".`);
    }
    return Number.parseInt(value, 10);
  };

  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour"),
  };
}

function formatDateParts(parts: { year: number; month: number; day: number }): string {
  const year = String(parts.year).padStart(4, "0");
  const month = String(parts.month).padStart(2, "0");
  const day = String(parts.day).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function shiftDateByDays(parts: { year: number; month: number; day: number }, offsetDays: number): { year: number; month: number; day: number } {
  const utcDate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  utcDate.setUTCDate(utcDate.getUTCDate() + offsetDays);
  return {
    year: utcDate.getUTCFullYear(),
    month: utcDate.getUTCMonth() + 1,
    day: utcDate.getUTCDate(),
  };
}

function getBusinessDate(timestamp: string, timezone: string, cutoffHour: number): string {
  const zoned = getZonedDateParts(timestamp, timezone);
  const adjusted = zoned.hour < cutoffHour ? shiftDateByDays(zoned, -1) : zoned;
  return formatDateParts(adjusted);
}

function splitCommitMessage(message: string): { title: string; body: string } {
  const normalized = message.replace(/\r\n/g, "\n");
  const [rawTitle, ...rest] = normalized.split("\n");
  const title = rawTitle.trim() || "(no commit title)";
  const body = rest.join("\n").trim();
  return { title, body };
}

function getRepoInfo(): { owner: string; name: string } {
  const [ownerFromEnv, repoFromEnv] = (process.env.GITHUB_REPOSITORY ?? "").split("/");
  return {
    owner: github.context.repo.owner || ownerFromEnv || "unknown-owner",
    name: github.context.repo.repo || repoFromEnv || "unknown-repo",
  };
}

function chunkRichText(text: string): RichTextItem[] {
  if (!text) {
    return [{ type: "text", text: { content: " " } }];
  }

  const chunks: RichTextItem[] = [];
  for (let i = 0; i < text.length; i += 2000) {
    chunks.push({
      type: "text",
      text: { content: text.slice(i, i + 2000) },
    });
  }
  return chunks;
}

function paragraphBlock(text: string, extraRichText: RichTextItem[] = []): BlockObjectRequestWithoutChildren {
  return {
    object: "block",
    type: "paragraph",
    paragraph: {
      rich_text: [...chunkRichText(text), ...extraRichText],
    },
  };
}

function headingBlock(text: string): BlockObjectRequest {
  return {
    object: "block",
    type: "heading_1",
    heading_1: {
      rich_text: chunkRichText(text),
    },
  };
}

function toggleBlock(text: string): BlockObjectRequest {
  return {
    object: "block",
    type: "toggle",
    toggle: {
      rich_text: chunkRichText(text),
      children: [],
    },
  };
}

function buildInitialPageBlocks(): BlockObjectRequest[] {
  return [
    headingBlock("Summary"),
    headingBlock("Done"),
    headingBlock("Issues"),
    headingBlock("Next"),
    headingBlock(COMMIT_SECTION_HEADING),
    toggleBlock(AUTO_COMMIT_LOG_TOGGLE_TITLE),
  ];
}

function buildHiddenShaMetadata(commitUrl: string): RichTextItem[] {
  return [
    {
      type: "text",
      text: {
        content: "\u200B",
        link: {
          url: commitUrl,
        },
      },
    },
  ];
}

function buildCommitBlocks(commit: PushCommit, repoInfo: { owner: string; name: string }): BlockObjectRequest[] {
  const { title, body } = splitCommitMessage(commit.message);
  const titleLine = title;
  const commitUrl = `https://github.com/${repoInfo.owner}/${repoInfo.name}/commit/${commit.id}`;
  const bodyLines: BlockObjectRequestWithoutChildren[] = body
    ? body.split(/\n/).map((line) => paragraphBlock(line))
    : [];

  return [
    {
      object: "block",
      type: "bulleted_list_item",
      bulleted_list_item: {
        rich_text: chunkRichText(titleLine),
        children: [
          paragraphBlock(`Repo: ${repoInfo.name}`, buildHiddenShaMetadata(commitUrl)),
          ...bodyLines,
        ],
      },
    },
  ];
}

async function listAllBlockChildren(notion: Client, blockId: string): Promise<any[]> {
  const children: any[] = [];
  let cursor: string | undefined;

  do {
    const response = await notion.blocks.children.list({
      block_id: blockId,
      start_cursor: cursor,
      page_size: 100,
    });
    children.push(...response.results);
    cursor = response.has_more ? response.next_cursor ?? undefined : undefined;
  } while (cursor);

  return children;
}

async function getAllDescendantText(notion: Client, blockId: string): Promise<string> {
  const parts: string[] = [];

  const walk = async (currentBlockId: string): Promise<void> => {
    const children = await listAllBlockChildren(notion, currentBlockId);
    for (const child of children) {
      const block = child as Record<string, any>;
      const type = block.type;
      const richText = block[type]?.rich_text;
      if (Array.isArray(richText)) {
        parts.push(richText.map((item: any) => item.plain_text ?? "").join(""));
        for (const item of richText) {
          const href = item?.href ?? item?.text?.link?.url;
          if (typeof href === "string") {
            parts.push(href);
          }
        }
      }
      if (block.has_children) {
        await walk(block.id);
      }
    }
  };

  await walk(blockId);
  return parts.join("\n");
}

function getBlockPlainText(block: any): string {
  const richText = block?.[block?.type]?.rich_text ?? [];
  return Array.isArray(richText) ? richText.map((item: any) => item.plain_text ?? "").join("") : "";
}

function findToggleBlockId(blocks: any[]): string | undefined {
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    if (block.type !== "toggle") {
      continue;
    }

    const toggleTitle = getBlockPlainText(block);
    const previousBlock = index > 0 ? blocks[index - 1] : undefined;
    const previousHeading = previousBlock?.type === "heading_1" ? getBlockPlainText(previousBlock) : undefined;

    if (toggleTitle === AUTO_COMMIT_LOG_TOGGLE_TITLE && previousHeading === COMMIT_SECTION_HEADING) {
      return block.id;
    }
  }

  return undefined;
}

function readNumberProperty(page: PageObjectResponse, propertyName: string): number {
  const property = page.properties[propertyName];
  if (!property) {
    throw new Error(`Notion page is missing number property "${propertyName}".`);
  }
  if (property.type !== "number") {
    throw new Error(`Notion property "${propertyName}" must be a number property.`);
  }
  return property.number ?? 0;
}

async function queryDailyLogPage(
  notion: Client,
  databaseId: string,
  datePropertyName: string,
  businessDate: string,
): Promise<PageObjectResponse | undefined> {
  const query: QueryDatabaseParameters = {
    database_id: databaseId,
    filter: {
      property: datePropertyName,
      date: {
        equals: businessDate,
      },
    },
    page_size: 2,
  };

  const response = await notion.databases.query(query);
  const pages = response.results.filter((result): result is PageObjectResponse => "properties" in result);

  if (pages.length > 1) {
    throw new Error(`Multiple Notion pages found for business date ${businessDate}. Expected exactly one.`);
  }

  return pages[0];
}

async function createDailyLogPage(notion: Client, inputs: ActionInputs, businessDate: string): Promise<PageObjectResponse> {
  core.info(`Creating new daily log page for ${businessDate}.`);

  const response = await notion.pages.create({
    parent: {
      database_id: inputs.notionDatabaseId,
    },
    properties: {
      [inputs.titlePropertyName]: {
        title: [
          {
            type: "text",
            text: {
              content: `${businessDate} Daily Log`,
            },
          },
        ],
      },
      [inputs.datePropertyName]: {
        date: {
          start: businessDate,
        },
      },
      [inputs.caseStudyPropertyName]: {
        checkbox: false,
      },
      [inputs.commitCountPropertyName]: {
        number: 0,
      },
    },
    children: buildInitialPageBlocks(),
  });

  if (!("properties" in response)) {
    throw new Error(`Unexpected Notion response while creating page for ${businessDate}.`);
  }

  return response;
}

async function resolvePageContext(notion: Client, inputs: ActionInputs, businessDate: string): Promise<NotionPageContext> {
  const existingPage = await queryDailyLogPage(notion, inputs.notionDatabaseId, inputs.datePropertyName, businessDate);
  const page = existingPage ?? (await createDailyLogPage(notion, inputs, businessDate));
  const topLevelBlocks = await listAllBlockChildren(notion, page.id);
  const toggleBlockId = findToggleBlockId(topLevelBlocks);

  if (!toggleBlockId) {
    throw new Error(`Page ${page.id} for ${businessDate} is missing the "${AUTO_COMMIT_LOG_TOGGLE_TITLE}" toggle under "${COMMIT_SECTION_HEADING}".`);
  }

  return { page, toggleBlockId };
}

async function appendCommitsForBusinessDate(
  notion: Client,
  inputs: ActionInputs,
  businessDate: string,
  commits: PushCommit[],
  repoInfo: { owner: string; name: string },
): Promise<number> {
  const pageContext = await resolvePageContext(notion, inputs, businessDate);
  const existingText = await getAllDescendantText(notion, pageContext.toggleBlockId);

  const commitsToAppend = commits.filter((commit) => !existingText.includes(commit.id));
  const skippedCount = commits.length - commitsToAppend.length;

  if (skippedCount > 0) {
    core.info(`Skipped ${skippedCount} duplicate commit(s) for ${businessDate}.`);
  }

  if (commitsToAppend.length === 0) {
    return 0;
  }

  const blocks = commitsToAppend.flatMap((commit) => buildCommitBlocks(commit, repoInfo));

  await notion.blocks.children.append({
    block_id: pageContext.toggleBlockId,
    children: blocks,
  });

  const currentCount = readNumberProperty(pageContext.page, inputs.commitCountPropertyName);
  const nextCount = currentCount + commitsToAppend.length;

  await notion.pages.update({
    page_id: pageContext.page.id,
    properties: {
      [inputs.commitCountPropertyName]: {
        number: nextCount,
      },
    },
  });

  core.info(`Appended ${commitsToAppend.length} commit(s) to ${businessDate}. Updated "${inputs.commitCountPropertyName}" to ${nextCount}.`);
  return commitsToAppend.length;
}

function groupCommitsByBusinessDate(commits: PushCommit[], timezone: string, cutoffHour: number): Map<string, PushCommit[]> {
  const deduped = new Map<string, GroupedCommit>();
  for (const commit of commits) {
    const businessDate = getBusinessDate(commit.timestamp, timezone, cutoffHour);
    deduped.set(commit.id, { businessDate, commit });
  }

  const sorted = [...deduped.values()].sort((a, b) => new Date(a.commit.timestamp).getTime() - new Date(b.commit.timestamp).getTime());
  const grouped = new Map<string, PushCommit[]>();

  for (const entry of sorted) {
    const current = grouped.get(entry.businessDate) ?? [];
    current.push(entry.commit);
    grouped.set(entry.businessDate, current);
  }

  return grouped;
}

async function run(): Promise<void> {
  try {
    const inputs = getInputs();
    const commits = getPushCommits();

    if (commits.length === 0) {
      core.info("No commits found in this push payload. Nothing to sync.");
      return;
    }

    const repoInfo = getRepoInfo();
    const grouped = groupCommitsByBusinessDate(commits, inputs.timezone, inputs.cutoffHour);
    const notion = new Client({ auth: inputs.notionToken });

    let appendedTotal = 0;
    for (const [businessDate, dayCommits] of grouped.entries()) {
      core.startGroup(`Syncing ${dayCommits.length} commit(s) for business date ${businessDate}`);
      appendedTotal += await appendCommitsForBusinessDate(notion, inputs, businessDate, dayCommits, repoInfo);
      core.endGroup();
    }

    core.setOutput("appended-count", String(appendedTotal));
    core.info(`Sync complete. Appended ${appendedTotal} new commit(s) across ${grouped.size} business day(s).`);
  } catch (error) {
    const message = error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error);
    core.setFailed(message);
  }
}

void run();
