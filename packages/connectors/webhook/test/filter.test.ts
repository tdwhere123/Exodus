import { assert, describe, it } from "@effect/vitest";

import {
  describeFailedWebhookFilter,
  findFailedWebhookFilter,
  matchesWebhookFilters,
} from "../src/filter.ts";
import type { WebhookDeliveryRequest } from "../src/redaction.ts";

const issueCommentRequest: WebhookDeliveryRequest = {
  method: "POST",
  path: "/api/hooks/hook-1",
  query: "env=prod",
  headers: {
    "content-type": "application/json",
    "x-github-event": "issue_comment",
  },
  bodyText: JSON.stringify({
    action: "created",
    issue: {
      number: 7,
      labels: [{ name: "bug" }, { name: "needs more info" }],
      assignees: [],
    },
    comment: {
      user: { login: "reporter", type: "User" },
    },
  }),
};

describe("webhook filter evaluation", () => {
  it("evaluates header, query, and scalar body paths across equals, notEquals, in, startsWith, and exists", () => {
    assert.isTrue(
      matchesWebhookFilters(
        [
          { path: "headers.x-github-event", op: "equals", value: "issue_comment" },
          { path: "query.env", op: "equals", value: "prod" },
          { path: "body.action", op: "equals", value: "created" },
          { path: "body.issue.number", op: "equals", value: "7" },
          { path: "body.comment.user.type", op: "notEquals", value: "Bot" },
          { path: "body.comment.user.login", op: "startsWith", value: "report" },
          { path: "body.action", op: "in", value: ["created", "edited"] },
          { path: "body.issue.labels", op: "exists" },
        ],
        issueCommentRequest,
      ),
    );
  });

  it("evaluates wildcard [] paths across arrays for equals, in, startsWith, notEquals, and exists", () => {
    assert.isNull(
      findFailedWebhookFilter(
        [
          { path: "body.issue.labels[]", op: "exists" },
          { path: "body.issue.labels[].name", op: "equals", value: "needs more info" },
          { path: "body.issue.labels[].name", op: "in", value: ["needs more info", "triage"] },
          { path: "body.issue.labels[].name", op: "startsWith", value: "needs" },
          { path: "body.issue.labels[].name", op: "notEquals", value: "wontfix" },
        ],
        issueCommentRequest,
      ),
    );

    const notEqualsFailure = findFailedWebhookFilter(
      [{ path: "body.issue.labels[].name", op: "notEquals", value: "bug" }],
      issueCommentRequest,
    );
    assert.deepEqual(notEqualsFailure, { index: 0, path: "body.issue.labels[].name" });
    assert.strictEqual(
      describeFailedWebhookFilter(notEqualsFailure!),
      "Filter 1 (body.issue.labels[].name) did not match.",
    );

    assert.isTrue(
      matchesWebhookFilters(
        [{ path: "body.issue.assignees[].login", op: "notEquals", value: "anyone" }],
        issueCommentRequest,
      ),
    );
    assert.isFalse(
      matchesWebhookFilters(
        [{ path: "body.issue.assignees[].login", op: "exists" }],
        issueCommentRequest,
      ),
    );
  });

  it("rejects filter lists exceeding 16 rules", () => {
    const filters = Array.from({ length: 17 }, () => ({
      path: "body.action",
      op: "equals" as const,
      value: "created",
    }));
    assert.isFalse(matchesWebhookFilters(filters, issueCommentRequest));
    assert.deepEqual(findFailedWebhookFilter(filters, issueCommentRequest), {
      index: 16,
      path: "body.action",
    });
  });

  it("blocks prototype pollution and inherited property traversal on __proto__, constructor, and prototype", () => {
    const poisonedRequest: WebhookDeliveryRequest = {
      method: "POST",
      path: "/api/hooks/hook-1",
      query: "__proto__=polluted",
      headers: {
        "content-type": "application/json",
        constructor: "fake",
      },
      bodyText: '{"__proto__":{"isAdmin":"true"},"constructor":{"prototype":{"polluted":"yes"}}}',
    };

    assert.isFalse(
      matchesWebhookFilters([{ path: "body.__proto__.isAdmin", op: "exists" }], poisonedRequest),
    );
    assert.isFalse(
      matchesWebhookFilters(
        [{ path: "body.__proto__.isAdmin", op: "equals", value: "true" }],
        poisonedRequest,
      ),
    );
    assert.isFalse(
      matchesWebhookFilters(
        [{ path: "body.constructor.prototype.polluted", op: "exists" }],
        poisonedRequest,
      ),
    );
    assert.isFalse(
      matchesWebhookFilters([{ path: "headers.constructor", op: "exists" }], poisonedRequest),
    );
    assert.isFalse(
      matchesWebhookFilters([{ path: "query.__proto__", op: "exists" }], poisonedRequest),
    );
    assert.isFalse(
      matchesWebhookFilters([{ path: "body.toString", op: "exists" }], issueCommentRequest),
    );
  });
});
