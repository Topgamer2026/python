// Public workout share links: account-owned comments and stars. Pure logic is
// tested directly; no HTTP server, keys or network needed.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createShare, shareDetail, addComment, toggleStar,
  MAX_COMMENT_LENGTH, MAX_COMMENTS, displayName,
} from "../src/sharing.js";

const owner = { id: "u_owner", email: "owner@example.com", name: "Owner" };
const reader = { id: "u_reader", email: "reader@example.com", name: "Reader" };

function sampleDb() {
  return {
    workouts: [{
      id: "w_1", sport: "swimming", ownerId: owner.id, ownerEmail: owner.email,
      sessions: [{ day: 1 }],
    }],
    shares: [],
  };
}

function makeShare(db) {
  return createShare(db, {
    workoutId: "w_1",
    user: owner,
    makeCode: () => "ABC234",
    now: "2026-01-01T00:00:00.000Z",
  });
}

describe("public share links", () => {
  it("creates one unguessable code per plan and reuses it on later requests", () => {
    const db = sampleDb();
    const first = makeShare(db);
    assert.equal(first.share.code, "ABC234");
    assert.equal(first.reused, false);
    assert.deepEqual(first.share.comments, []);
    assert.deepEqual(first.share.stars, []);

    const second = makeShare(db);
    assert.equal(second.reused, true);
    assert.equal(second.share.code, "ABC234");
    assert.equal(db.shares.length, 1);
  });

  it("only lets the plan's owner create a share", () => {
    const db = sampleDb();
    const result = createShare(db, { workoutId: "w_1", user: reader, makeCode: () => "ZZZ999" });
    assert.equal(result.status, 403);
    assert.equal(db.shares.length, 0);
    assert.equal(createShare(db, { workoutId: "missing", user: owner, makeCode: () => "X" }).status, 404);
  });

  it("keeps older Watch share records (without comments/stars) working", () => {
    const db = sampleDb();
    db.shares.push({ code: "WAT123", workoutId: "w_1", ownerId: owner.id, ownerEmail: owner.email });
    const reused = makeShare(db);
    assert.equal(reused.share.code, "WAT123");
    assert.deepEqual(reused.share.comments, []);
    assert.deepEqual(reused.share.stars, []);
  });

  it("returns a public read with the plan, owner, comments and star state", () => {
    const db = sampleDb();
    makeShare(db);
    addComment(db, "abc234", reader, "  Nice plan!  ", { now: "2026-01-02T00:00:00.000Z", makeId: () => "c_1" });
    toggleStar(db, "ABC234", reader);
    const users = { u_owner: owner, u_reader: reader };
    const anonymous = shareDetail(db, "abc234", null, (id) => users[id]);
    assert.equal(anonymous.ok, true);
    assert.equal(anonymous.code, "ABC234");
    assert.equal(anonymous.workout.id, "w_1");
    assert.equal(anonymous.owner, "Owner");
    assert.equal(anonymous.stars, 1);
    assert.equal(anonymous.starredByMe, false);
    assert.deepEqual(anonymous.comments, [{
      id: "c_1", authorId: reader.id, authorName: "Reader",
      text: "Nice plan!", createdAt: "2026-01-02T00:00:00.000Z",
    }]);

    const signedIn = shareDetail(db, "ABC234", reader, (id) => users[id]);
    assert.equal(signedIn.starredByMe, true);
  });

  it("404s for unknown links and deleted plans", () => {
    const db = sampleDb();
    assert.equal(shareDetail(db, "NOPE11", null).status, 404);
    makeShare(db);
    db.workouts = [];
    assert.equal(shareDetail(db, "ABC234", null).status, 404);
  });
});

describe("comments and stars", () => {
  it("requires a non-empty comment and attributes it to the signed-in account", () => {
    const db = sampleDb();
    makeShare(db);
    const blank = addComment(db, "ABC234", reader, "   ");
    assert.equal(blank.status, 400);
    assert.equal(db.shares[0].comments.length, 0);

    const long = "x".repeat(MAX_COMMENT_LENGTH + 100);
    const result = addComment(db, "ABC234", reader, long, { makeId: () => "c_long" });
    assert.equal(result.comment.text.length, MAX_COMMENT_LENGTH);
    assert.equal(result.comment.authorId, reader.id);
    assert.equal(result.comment.authorName, "Reader");
  });

  it("caps the history so a popular link stays small", () => {
    const db = sampleDb();
    makeShare(db);
    for (let i = 0; i < MAX_COMMENTS + 10; i++) {
      addComment(db, "ABC234", reader, `comment ${i}`);
    }
    assert.equal(db.shares[0].comments.length, MAX_COMMENTS);
    assert.equal(db.shares[0].comments.at(-1).text, `comment ${MAX_COMMENTS + 9}`);
  });

  it("toggles a star per account without duplicates", () => {
    const db = sampleDb();
    makeShare(db);
    assert.deepEqual(toggleStar(db, "ABC234", reader), { starred: true, stars: 1 });
    assert.deepEqual(toggleStar(db, "ABC234", owner), { starred: true, stars: 2 });
    assert.deepEqual(toggleStar(db, "ABC234", reader), { starred: false, stars: 1 });
    assert.equal(toggleStar(db, "ABC234", reader).starred, true);
    assert.equal(db.shares[0].stars.filter((id) => id === reader.id).length, 1);
  });

  it("rejects writes to unknown links", () => {
    const db = sampleDb();
    assert.equal(addComment(db, "NOPE11", reader, "hi").status, 404);
    assert.equal(toggleStar(db, "NOPE11", reader).status, 404);
  });

  it("falls back to an email name or a generic label", () => {
    assert.equal(displayName({ email: "swimmer@example.com" }), "swimmer");
    assert.equal(displayName(null), "Swimmer");
  });
});

describe("server / static parity", () => {
  it("ships identical logic in the browser bundle", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const serverFile = fs.readFileSync(path.join(here, "../src/sharing.js"), "utf8");
    const browserFile = fs.readFileSync(path.join(here, "../../web/src/lib/sharing.js"), "utf8");
    assert.equal(browserFile, serverFile);
  });
});
