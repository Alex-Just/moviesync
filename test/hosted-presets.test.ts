import test from "node:test";
import assert from "node:assert/strict";
import type { CriteriaPreset } from "../src/recs/presets.ts";
import {
  HOSTED_ORIGIN,
  clerkHeaders,
  createHostedTestApp,
  hostedRequest,
} from "./helpers/hosted-app.ts";
import type { HostedTestApp } from "./helpers/hosted-app.ts";

const NOW = "2026-12-28T00:00:00.000Z";

function setup() {
  let current = new Date(NOW);
  const ctx = createHostedTestApp({ now: () => current });
  return {
    ctx,
    advance(iso: string) {
      current = new Date(iso);
    },
  };
}

function request(
  ctx: HostedTestApp,
  method: string,
  path: string,
  body?: unknown,
  user = "alice",
) {
  return hostedRequest(ctx.app, ctx.env, path, {
    method,
    headers: clerkHeaders(user),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function getMe(ctx: HostedTestApp, user = "alice") {
  return hostedRequest(ctx.app, ctx.env, "/api/me", {
    headers: { authorization: `Bearer ${user}` },
  });
}

test("preset CRUD and active preset state stay synced on the account", async () => {
  const { ctx, advance } = setup();
  try {
    const firstRes = await request(ctx, "POST", "/api/me/presets", {
      name: "  Family night  ",
      criteria: "type=film&genres=Drama&sort=title",
    });
    assert.equal(firstRes.status, 200);
    const first = ((await firstRes.json()) as { preset: CriteriaPreset })
      .preset;
    assert.match(first.id, /^[0-9a-f-]{36}$/);
    assert.equal(first.name, "Family night");
    assert.equal(first.criteria, "type=film&genres=Drama&sort=title");
    assert.equal(first.createdAt, NOW);
    assert.equal(first.updatedAt, NOW);

    advance("2026-12-28T00:01:00.000Z");
    const secondRes = await request(ctx, "POST", "/api/me/presets", {
      name: "TV picks",
      criteria: "type=tv&limit=48",
    });
    assert.equal(secondRes.status, 200);
    const second = ((await secondRes.json()) as { preset: CriteriaPreset })
      .preset;

    const listed = await hostedRequest(ctx.app, ctx.env, "/api/me/presets", {
      headers: { authorization: "Bearer alice" },
    });
    assert.equal(listed.status, 200);
    assert.deepEqual(await listed.json(), {
      presets: [first, second],
      activePresetId: null,
    });

    const initialMe = (await (await getMe(ctx)).json()) as {
      activePresetId: string | null;
      presets: CriteriaPreset[];
    };
    assert.equal(initialMe.activePresetId, null);
    assert.deepEqual(initialMe.presets, [first, second]);

    advance("2026-12-28T00:02:00.000Z");
    const updatedRes = await request(
      ctx,
      "PUT",
      `/api/me/presets/${first.id}`,
      { name: "Family films", criteria: "type=film&yearFrom=2000&sort=title" },
    );
    assert.equal(updatedRes.status, 200);
    const updated = ((await updatedRes.json()) as { preset: CriteriaPreset })
      .preset;
    assert.equal(updated.name, "Family films");
    assert.equal(updated.criteria, "type=film&yearFrom=2000&sort=title");
    assert.equal(updated.createdAt, NOW);
    assert.equal(updated.updatedAt, "2026-12-28T00:02:00.000Z");

    const renameRes = await request(ctx, "PUT", `/api/me/presets/${first.id}`, {
      name: "Family",
    });
    assert.equal(renameRes.status, 200);
    const renamed = ((await renameRes.json()) as { preset: CriteriaPreset })
      .preset;
    assert.equal(renamed.name, "Family");
    assert.equal(renamed.criteria, updated.criteria);

    const applyRes = await request(ctx, "PUT", "/api/me/active-preset", {
      presetId: first.id,
    });
    assert.equal(applyRes.status, 200);
    assert.deepEqual(await applyRes.json(), {
      activePresetId: first.id,
      criteria: updated.criteria,
    });

    let me = (await (await getMe(ctx)).json()) as {
      criteria: string;
      activePresetId: string | null;
      presets: CriteriaPreset[];
    };
    assert.equal(me.criteria, updated.criteria);
    assert.equal(me.activePresetId, first.id);

    // Editing current criteria keeps the active selection so the UI can mark
    // it as edited and reset back to the saved preset.
    const criteriaRes = await request(ctx, "PUT", "/api/me/criteria", {
      criteria: "type=film&sort=title",
    });
    assert.equal(criteriaRes.status, 200);
    me = (await (await getMe(ctx)).json()) as {
      criteria: string;
      activePresetId: string | null;
      presets: CriteriaPreset[];
    };
    assert.equal(me.criteria, "type=film&sort=title");
    assert.equal(me.activePresetId, first.id);

    const applySecond = await request(ctx, "PUT", "/api/me/active-preset", {
      presetId: second.id,
    });
    assert.equal(applySecond.status, 200);
    assert.deepEqual(await applySecond.json(), {
      activePresetId: second.id,
      criteria: second.criteria,
    });

    const clearRes = await request(ctx, "PUT", "/api/me/active-preset", {
      presetId: null,
    });
    assert.equal(clearRes.status, 200);
    assert.deepEqual(await clearRes.json(), {
      activePresetId: null,
      criteria: second.criteria,
    });

    const applyAgain = await request(ctx, "PUT", "/api/me/active-preset", {
      presetId: second.id,
    });
    assert.equal(applyAgain.status, 200);
    const deleteActive = await request(
      ctx,
      "DELETE",
      `/api/me/presets/${second.id}`,
    );
    assert.equal(deleteActive.status, 200);
    assert.deepEqual(await deleteActive.json(), {
      deleted: true,
      activePresetId: null,
    });
    me = (await (await getMe(ctx)).json()) as {
      criteria: string;
      activePresetId: string | null;
      presets: CriteriaPreset[];
    };
    assert.equal(me.activePresetId, null);
    assert.equal(me.criteria, second.criteria);
    assert.deepEqual(
      me.presets.map((preset) => preset.id),
      [first.id],
    );

    const missingUpdate = await request(ctx, "PUT", "/api/me/presets/missing", {
      name: "Nope",
    });
    assert.equal(missingUpdate.status, 404);
    const missingDelete = await request(
      ctx,
      "DELETE",
      "/api/me/presets/missing",
      undefined,
    );
    assert.equal(missingDelete.status, 404);
    const missingApply = await request(ctx, "PUT", "/api/me/active-preset", {
      presetId: "missing",
    });
    assert.equal(missingApply.status, 404);
  } finally {
    ctx.close();
  }
});

test("presets enforce validation, uniqueness, limits, and user isolation", async () => {
  const { ctx, advance } = setup();
  try {
    const invalid: Array<{ body: unknown; status: number }> = [
      { body: { name: "", criteria: "" }, status: 400 },
      { body: { name: "x".repeat(61), criteria: "" }, status: 400 },
      { body: { name: "Valid", criteria: "sort=bogus" }, status: 400 },
      {
        body: { name: "Valid", criteria: "yearFrom=2020&yearTo=2010" },
        status: 400,
      },
      { body: { name: "Valid" }, status: 400 },
      { body: null, status: 400 },
    ];
    for (const entry of invalid) {
      const res = await request(ctx, "POST", "/api/me/presets", entry.body);
      assert.equal(res.status, entry.status, JSON.stringify(entry.body));
    }
    for (const body of [
      { presetId: undefined },
      { presetId: 5 },
      { presetId: "" },
    ]) {
      const res = await request(ctx, "PUT", "/api/me/active-preset", body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    const emptyUpdate = await request(
      ctx,
      "PUT",
      "/api/me/presets/missing",
      {},
    );
    assert.equal(emptyUpdate.status, 400);

    const createdRes = await request(ctx, "POST", "/api/me/presets", {
      name: "Favorites",
      criteria: "minScore=8",
    });
    assert.equal(createdRes.status, 200);
    const created = ((await createdRes.json()) as { preset: CriteriaPreset })
      .preset;

    const duplicate = await request(ctx, "POST", "/api/me/presets", {
      name: "  favorites ",
      criteria: "",
    });
    assert.equal(duplicate.status, 409);
    assert.deepEqual(await duplicate.json(), {
      error: "Preset name already exists",
    });

    // The same name is allowed for another user, and Alice's preset is isolated.
    advance("2026-12-28T00:05:00.000Z");
    const bobCreate = await request(
      ctx,
      "POST",
      "/api/me/presets",
      { name: "Favorites", criteria: "type=tv&sort=title" },
      "bob",
    );
    assert.equal(bobCreate.status, 200);
    const bobPreset = ((await bobCreate.json()) as { preset: CriteriaPreset })
      .preset;
    assert.notEqual(bobPreset.id, created.id);

    for (const [method, path, body] of [
      ["PUT", `/api/me/presets/${created.id}`, { name: "Stolen" }],
      ["DELETE", `/api/me/presets/${created.id}`, undefined],
      ["PUT", "/api/me/active-preset", { presetId: created.id }],
    ] as const) {
      const res = await request(ctx, method, path, body, "bob");
      assert.equal(res.status, 404, `${method} ${path}`);
    }
    const bobMe = (await (await getMe(ctx, "bob")).json()) as {
      presets: CriteriaPreset[];
      activePresetId: string | null;
    };
    assert.deepEqual(
      bobMe.presets.map((preset) => preset.id),
      [bobPreset.id],
    );
    assert.equal(bobMe.activePresetId, null);

    // Duplicate name on update is also rejected.
    const secondRes = await request(ctx, "POST", "/api/me/presets", {
      name: "Second",
      criteria: "",
    });
    assert.equal(secondRes.status, 200);
    const second = ((await secondRes.json()) as { preset: CriteriaPreset })
      .preset;
    const conflict = await request(ctx, "PUT", `/api/me/presets/${second.id}`, {
      name: "favorites",
    });
    assert.equal(conflict.status, 409);

    const invalidUpdate = await request(
      ctx,
      "PUT",
      `/api/me/presets/${second.id}`,
      { criteria: "sort=bogus" },
    );
    assert.equal(invalidUpdate.status, 400);

    // Preset limit.
    for (let index = 2; index < 30; index += 1) {
      advance(new Date(Date.parse(NOW) + index * 60_000).toISOString());
      const res = await request(ctx, "POST", "/api/me/presets", {
        name: `Preset ${index}`,
        criteria: "",
      });
      assert.equal(res.status, 200, `preset ${index}`);
    }
    const overLimit = await request(ctx, "POST", "/api/me/presets", {
      name: "Preset 30",
      criteria: "",
    });
    assert.equal(overLimit.status, 409);
    assert.deepEqual(await overLimit.json(), { error: "Preset limit reached" });
  } finally {
    ctx.close();
  }
});

test("preset mutations require same-origin JSON and data deletion wipes presets", async () => {
  const { ctx } = setup();
  try {
    const createdRes = await request(ctx, "POST", "/api/me/presets", {
      name: "Wipe me",
      criteria: "type=film",
    });
    assert.equal(createdRes.status, 200);
    const created = ((await createdRes.json()) as { preset: CriteriaPreset })
      .preset;

    const noOrigin = await hostedRequest(ctx.app, ctx.env, "/api/me/presets", {
      method: "POST",
      headers: {
        authorization: "Bearer alice",
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Nope", criteria: "" }),
    });
    assert.equal(noOrigin.status, 403);
    const wrongOrigin = await hostedRequest(
      ctx.app,
      ctx.env,
      "/api/me/presets",
      {
        method: "POST",
        headers: {
          ...clerkHeaders("alice"),
          origin: "https://evil.example",
        },
        body: JSON.stringify({ name: "Nope", criteria: "" }),
      },
    );
    assert.equal(wrongOrigin.status, 403);
    const nonJson = await hostedRequest(
      ctx.app,
      ctx.env,
      `/api/me/presets/${created.id}`,
      {
        method: "DELETE",
        headers: {
          authorization: "Bearer alice",
          origin: HOSTED_ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "text/plain",
        },
      },
    );
    assert.equal(nonJson.status, 415);

    const applyRes = await request(ctx, "PUT", "/api/me/active-preset", {
      presetId: created.id,
    });
    assert.equal(applyRes.status, 200);
    const wipe = await request(ctx, "DELETE", "/api/me/data", undefined);
    assert.equal(wipe.status, 200);
    assert.equal(
      Number(
        ctx.sql(
          "SELECT COUNT(*) AS n FROM criteria_presets WHERE user_id = ?",
          ["user_alice"],
        )[0]!.n,
      ),
      0,
    );
    assert.equal(
      Number(
        ctx.sql("SELECT COUNT(*) AS n FROM accounts WHERE user_id = ?", [
          "user_alice",
        ])[0]!.n,
      ),
      0,
    );
  } finally {
    ctx.close();
  }
});
