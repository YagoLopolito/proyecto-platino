import { test, expect } from "../fixtures/test";
import { seedGameWithTrophies } from "../helpers/seed";
import { testGameTitle } from "../helpers/ids";

/**
 * Detalle de juego (`/juegos/[id]`; los trofeos viven en la tab
 * `/juegos/[id]/trofeos` desde la ficha unificada, issue #186). Casos GAME-01 y GAME-07 de
 * TESTING_PRD.md §6.4 (los P0). El resto del catálogo de trofeos se seedea
 * directo con service role (`seedGameWithTrophies`) en vez de pasar por el
 * sync mockeado: no hay nada de PSN que estos casos necesiten ejercitar.
 */
test.describe("Detalle de juego", () => {
  test("GAME-01: la lista de trofeos trae todos los del fixture", async ({
    page,
    supabase,
    users,
  }) => {
    const { gameId } = await seedGameWithTrophies(supabase, users.userA.id, {
      n: 6,
      nameSuffix: "Detalle Uno",
      np: 101,
    });

    await page.goto(`/juegos/${gameId}/trofeos`);
    // La tira de progreso de la tab: 0 de 6.
    await expect(page.getByRole("definition").filter({ hasText: "0/6" })).toBeVisible();

    for (let i = 1; i <= 6; i++) {
      await expect(page.getByText(`Trofeo ${i}`, { exact: false })).toBeVisible();
    }
  });

  test("GAME-07: no se filtran trofeos ajenos al abrir el juego de otro usuario", async ({
    browser,
    supabase,
    users,
  }) => {
    const { gameId, trophyIds } = await seedGameWithTrophies(supabase, users.userA.id, {
      n: 4,
      nameSuffix: "Detalle Ajeno",
      np: 102,
    });

    // userA desbloquea 2 de los 4 trofeos.
    await supabase.from("user_trophies").upsert(
      trophyIds.slice(0, 2).map((trophyId) => ({
        user_id: users.userA.id,
        trophy_id: trophyId,
        unlocked_at: new Date().toISOString(),
      })),
      { onConflict: "user_id,trophy_id" },
    );

    // userB también tiene el juego en su biblioteca (games/trophies son
    // catálogo compartido), pero nunca desbloqueó nada.
    await supabase
      .from("user_games")
      .upsert({ user_id: users.userB.id, game_id: gameId }, { onConflict: "user_id,game_id" });

    const context = await browser.newContext({ storageState: "e2e/.auth/user-b.json" });
    const page = await context.newPage();
    try {
      await page.goto(`/juegos/${gameId}/trofeos`);
      // El % de completitud de userB tiene que ser 0/4: si se filtraran mal
      // los trofeos ajenos, acá aparecería el progreso de userA. Los dos
      // números viven en celdas separadas de la tira de stats de la tab.
      const stats = page.getByRole("definition");
      await expect(stats.filter({ hasText: "0/4" })).toBeVisible();
      await expect(stats.filter({ hasText: "0%" }).first()).toBeVisible();
    } finally {
      await context.close();
      await supabase
        .from("user_games")
        .delete()
        .eq("user_id", users.userB.id)
        .eq("game_id", gameId);
    }
  });

  test("GAME-08: la ficha cachea los datos de catálogo aunque el juego lo haya creado otro usuario", async ({
    browser,
    supabase,
    users,
  }) => {
    // El juego lo crea userA: la RLS de `games` sólo deja actualizar las filas
    // propias, así que este es exactamente el caso que antes no cacheaba nada
    // (y dejaba la ficha sin fondo ni descripción, volviendo a pegarle a las
    // APIs externas en cada visita).
    const { gameId } = await seedGameWithTrophies(supabase, users.userA.id, {
      n: 2,
      nameSuffix: "Cache Ajeno",
      np: 103,
    });

    const context = await browser.newContext({ storageState: "e2e/.auth/user-b.json" });
    const page = await context.newPage();
    try {
      // userB no tiene el juego en su biblioteca: desde la ficha unificada
      // (issue #186) igual la puede abrir, que es justo lo que se prueba.
      await page.goto(`/juegos/${gameId}`);
      await expect(page.getByRole("heading", { name: testGameTitle("Cache Ajeno") })).toBeVisible();

      // `background_url` se escribe siempre que se haya intentado buscarlo
      // (string vacío = "ya buscamos y no había"), así que sirve de marca de
      // que el update realmente entró, sin depender de ninguna API externa.
      await expect
        .poll(async () => {
          const { data } = await supabase
            .from("games")
            .select("background_url")
            .eq("id", gameId)
            .single();
          return data?.background_url ?? null;
        })
        .not.toBeNull();
    } finally {
      await context.close();
    }
  });

  test("GAME-09: un nombre largo no esconde el chip de Obtenido en mobile", async ({
    page,
    supabase,
    users,
  }) => {
    const { gameId } = await seedGameWithTrophies(supabase, users.userA.id, {
      n: 2,
      nameSuffix: "Detalle Nombre Largo",
      np: 109,
    });
    const longName = `${testGameTitle("Detalle Nombre Largo")} - "Un nombre de trofeo tan largo que no entra en una pantalla de celular ni de casualidad"`;
    const { data: trophy, error } = await supabase
      .from("trophies")
      .update({ name: longName, hidden: true })
      .eq("game_id", gameId)
      .eq("trophy_id", "t1")
      .select("id")
      .single();
    expect(error).toBeNull();
    await supabase
      .from("user_trophies")
      .upsert(
        { user_id: users.userA.id, trophy_id: trophy!.id, unlocked_at: "2026-01-10T12:00:00.000Z" },
        { onConflict: "user_id,trophy_id" },
      );

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/juegos/${gameId}/trofeos`);

    const row = page.getByRole("listitem").filter({ hasText: "Un nombre de trofeo tan largo" });
    const chip = row.getByText("Obtenido", { exact: true });
    await expect(chip).toBeVisible();

    // `toBeVisible` no detecta un recorte por `overflow: hidden`: el chip
    // tiene que quedar entero dentro de la fila, no detrás del "…".
    const rowBox = await row.boundingBox();
    const chipBox = await chip.boundingBox();
    expect(chipBox!.x + chipBox!.width).toBeLessThanOrEqual(rowBox!.x + rowBox!.width);
  });

  test("GAME-10: un trofeo con contador muestra cuánto llevás y cuánto falta", async ({
    page,
    supabase,
    users,
  }) => {
    const { gameId, trophyIds } = await seedGameWithTrophies(supabase, users.userA.id, {
      n: 3,
      nameSuffix: "Detalle Contador",
      np: 110,
    });
    // Pendiente con contador (3 de 10) y obtenido con contador (no se muestra).
    const { error } = await supabase.from("user_trophy_progress").upsert(
      [
        { user_id: users.userA.id, trophy_id: trophyIds[0], progress: 3, target: 10 },
        { user_id: users.userA.id, trophy_id: trophyIds[1], progress: 5, target: 5 },
      ],
      { onConflict: "user_id,trophy_id" },
    );
    expect(error).toBeNull();
    await supabase
      .from("user_trophies")
      .upsert(
        {
          user_id: users.userA.id,
          trophy_id: trophyIds[1],
          unlocked_at: "2026-01-10T12:00:00.000Z",
        },
        { onConflict: "user_id,trophy_id" },
      );

    await page.goto(`/juegos/${gameId}/trofeos`);

    const bars = page.getByRole("progressbar", { name: /^Progreso de / });
    await expect(bars).toHaveCount(1);
    await expect(bars).toHaveAttribute("aria-valuenow", "3");
    await expect(bars).toHaveAttribute("aria-valuemax", "10");
    await expect(page.getByText("3/10 · faltan 7")).toBeVisible();
  });

  /**
   * GAME-11: con íconos que el juego ya dibuja en gris (GTA VI), el
   * `grayscale` del pendiente casi no se notaba. Además del chip, la fila
   * obtenida lleva la regla de `success` y la marca del tilde; la pendiente,
   * el candado y el nombre atenuado.
   */
  test("GAME-11: obtenido y pendiente se distinguen sin depender del color del ícono", async ({
    page,
    supabase,
    users,
  }) => {
    const { gameId, trophyIds } = await seedGameWithTrophies(supabase, users.userA.id, {
      n: 2,
      nameSuffix: "Detalle Estado",
      np: 3900,
    });
    await supabase
      .from("user_trophies")
      .upsert(
        { user_id: users.userA.id, trophy_id: trophyIds[0], unlocked_at: "2026-01-10T12:00:00.000Z" },
        { onConflict: "user_id,trophy_id" },
      );

    await page.goto(`/juegos/${gameId}/trofeos`);

    const obtained = page.locator(`#trofeo-${trophyIds[0]}`);
    const pending = page.locator(`#trofeo-${trophyIds[1]}`);
    await expect(obtained.locator('[data-trophy-state="obtained"]')).toBeVisible();
    await expect(pending.locator('[data-trophy-state="pending"]')).toBeVisible();

    // La regla lateral: un box-shadow inset sólo en la fila obtenida.
    const shadowOf = (row: typeof obtained) =>
      row.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(await shadowOf(obtained)).toContain("inset");
    expect(await shadowOf(pending)).not.toContain("inset");

    // El nombre del pendiente va en otra tinta que el del obtenido.
    const nameColor = (row: typeof obtained) =>
      row.locator("p").first().evaluate((el) => getComputedStyle(el).color);
    expect(await nameColor(pending)).not.toBe(await nameColor(obtained));
  });
});
