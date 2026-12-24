import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Mismo criterio que `ci-secreto-de-sesion.test.ts`: sin comentarios, porque los
// workflows explican el defecto citando la expresión.
const leer = (nombre: string) =>
  readFileSync(resolve(process.cwd(), ".github/workflows", nombre), "utf8").replace(/\r\n/g, "\n");

const sinComentarios = (nombre: string) =>
  leer(nombre)
    .split("\n")
    .map((l) => l.replace(/(^|\s)#.*$/, "$1"))
    .join("\n");

// El cuerpo de un job: desde `  id:` hasta el siguiente job.
const cuerpoDe = (yml: string, id: string) => {
  const lineas = yml.split("\n");
  const i = lineas.findIndex((l) => l === `  ${id}:`);
  expect(i).toBeGreaterThan(-1);
  const j = lineas.findIndex((l, k) => k > i && /^ {2}[\w-]+:\s*$/.test(l));
  return lineas.slice(i, j === -1 ? undefined : j).join("\n");
};

// Un paso por su nombre, hasta el siguiente.
const pasoDe = (cuerpo: string, nombre: string) => {
  const i = cuerpo.indexOf(`- name: ${nombre}`);
  expect(i).toBeGreaterThan(-1);
  const j = cuerpo.indexOf("\n      - ", i + 1);
  return cuerpo.slice(i, j === -1 ? undefined : j);
};

// El script de un paso `run: |`, sin la sangría, tal como lo corre el runner.
const scriptDe = (paso: string) => {
  const lineas = paso.slice(paso.indexOf("run: |")).split("\n").slice(1);
  const fin = lineas.findIndex((l) => l.trim() !== "" && !l.startsWith("          "));
  return lineas
    .slice(0, fin === -1 ? undefined : fin)
    .map((l) => l.replace(/^ {10}/, ""))
    .join("\n");
};

// El `if: >` de un job, o el `group: >-` del workflow: texto plegado de Actions.
const plegado = (yml: string, patron: RegExp) => {
  const m = patron.exec(yml);
  expect(m).not.toBeNull();
  return m![1].replace(/\n/g, " ");
};

// Las expresiones de estos workflows son JavaScript con otras funciones: se
// evalúan con los nombres del contexto reemplazados por variables.
const evaluar = (expresion: string, entorno: string, evento: string) => {
  const js = expresion
    .replace(/\$\{\{|\}\}/g, "")
    .replace(/format\('post-deploy-sin-cola-\{0\}', github\.run_id\)/g, "'sin-cola'")
    .replace(/format\('carga-sin-cola-\{0\}', github\.run_id\)/g, "'carga-sin-cola'")
    .replace(/!cancelled\(\)|always\(\)/g, "true")
    .replace(/needs\.validar_url\.result/g, "'skipped'")
    .replace(/github\.event\.deployment_status\.state/g, "'success'")
    .replace(/github\.event\.deployment\.environment/g, "entorno")
    .replace(/github\.(event\.deployment\.)?sha\b/g, "'abc123'")
    .replace(/github\.event_name/g, "evento");
  return new Function(
    "entorno",
    "evento",
    "startsWith",
    "endsWith",
    "format",
    `return (${js});`,
  )(
    entorno,
    evento,
    (a: string, b: string) => a.startsWith(b),
    (a: string, b: string) => a.endsWith(b),
    (s: string, ...a: unknown[]) => s.replace(/\{(\d+)\}/g, (_, i) => String(a[Number(i)])),
  );
};

const DEV = "Production – claimmix";
const QA = "Production – claimmix-qa";
const PRD = "Production – claimmix-prd";
const PREVIEW = "Preview – claimmix";

const hayBash =
  spawnSync("bash", ["-c", 'printf %s "$SONDA"'], { encoding: "utf8", env: { ...process.env, SONDA: "ok" } }).stdout === "ok";

describe("lo previo al merge no se dispara con prd", () => {
  it.each(["ci.yml", "codeql.yml", "secrets.yml"])("%s: pull_request sólo hacia main y qa", (nombre) => {
    const m = /pull_request:\s*branches:\s*\[([^\]]*)\]/.exec(sinComentarios(nombre));
    expect(m).not.toBeNull();
    const ramas = m![1].split(",").map((r) => r.trim());
    expect(ramas).toEqual(["main", "qa"]);
    expect(ramas).not.toContain("prd");
  });
});

describe("post-deploy.yml: cada job mira el nombre de su entorno", () => {
  const yml = sinComentarios("post-deploy.yml");
  const condicion = (id: string) => plegado(cuerpoDe(yml, id) + "\n", /^ {4}if: >-?\n((?: {6,}\S.*\n)+)/m);

  // [job, dev, qa, prd, vista previa]
  it.each([
    ["dev", true, false, false, false],
    ["ensayo_previo", true, false, false, false],
    ["qa_secretos", false, true, false, false],
    ["qa", false, true, false, false],
    ["qa_veredicto", false, true, false, false],
    ["prd", false, false, true, false],
    ["paridad", true, true, true, false],
  ])("%s corre en dev=%s, qa=%s, prd=%s, preview=%s", (id, dev, qa, prd, preview) => {
    const si = condicion(id as string);
    expect(evaluar(si, DEV, "deployment_status")).toBe(dev);
    expect(evaluar(si, QA, "deployment_status")).toBe(qa);
    expect(evaluar(si, PRD, "deployment_status")).toBe(prd);
    expect(evaluar(si, PREVIEW, "deployment_status")).toBe(preview);
  });

  it("un disparo a mano sólo entra a `dev`", () => {
    expect(evaluar(condicion("dev"), "", "workflow_dispatch")).toBe(true);
    for (const id of ["ensayo_previo", "qa_secretos", "qa", "prd", "paridad"]) {
      expect(evaluar(condicion(id), "", "workflow_dispatch")).toBe(false);
    }
  });

  it("el grupo de concurrencia es el mismo reparto, con una cola por base", () => {
    const grupo = plegado(yml, /^concurrency:\n {2}group: >-\n((?: {4}\S.*\n)+)/m);
    expect(evaluar(grupo, DEV, "deployment_status")).toBe("post-deploy-dev");
    expect(evaluar(grupo, QA, "deployment_status")).toBe("post-deploy-qa");
    expect(evaluar(grupo, PRD, "deployment_status")).toBe("post-deploy-prd");
    expect(evaluar(grupo, PREVIEW, "deployment_status")).toBe("sin-cola");
    expect(evaluar(grupo, "", "workflow_dispatch")).toBe("post-deploy-dev");
  });

  it("el título de la corrida dice el entorno y el commit", () => {
    const titulo = plegado(yml, /^run-name: >-\n((?: {2}\S.*\n)+)/m);
    expect(evaluar(titulo, DEV, "deployment_status")).toBe("DEV · deploy abc123");
    expect(evaluar(titulo, QA, "deployment_status")).toBe("QA · deploy abc123");
    expect(evaluar(titulo, PRD, "deployment_status")).toBe("PRD · deploy abc123");
    expect(evaluar(titulo, PREVIEW, "deployment_status")).toBe("Vista previa · sin chequeos · abc123");
    expect(evaluar(titulo, "", "workflow_dispatch")).toBe("DEV · a mano · abc123");
  });

  it("el disparo a mano pide la URL y si ensaya, nada más", () => {
    const dispatch = yml.slice(yml.indexOf("  workflow_dispatch:"), yml.indexOf("\nconcurrency:"));
    const claves = [...dispatch.matchAll(/^ {6}([\w-]+):\s*$/gm)].map((m) => m[1]);
    expect(claves).toEqual(["url", "ensayar"]);
    const ensayar = dispatch.slice(dispatch.indexOf("      ensayar:"));
    expect(ensayar).toContain("type: boolean");
    expect(ensayar).toContain("default: true");
  });

  it("load-tests.yml: QA tiene su cola, cada proyecto la suya para las vistas previas, y lo de a mano espera", () => {
    const load = leer("load-tests.yml");
    const grupo = plegado(load, /^concurrency:\n {2}group: >-\n((?: {4}\S.*\n)+)/m);
    expect(evaluar(grupo, QA, "deployment_status")).toBe("carga-qa");
    expect(evaluar(grupo, PREVIEW, "deployment_status")).toBe(`carga-preview-${PREVIEW}`);
    expect(evaluar(grupo, DEV, "deployment_status")).toBe("carga-sin-cola");
    expect(evaluar(grupo, PRD, "deployment_status")).toBe("carga-sin-cola");
    expect(evaluar(grupo, "", "workflow_dispatch")).toBe("carga-a-mano");
  });

  it("el job de prd sólo mira la salud: nada que escriba ni heredado", () => {
    const prd = cuerpoDe(yml, "prd");
    expect(prd).toContain("/api/health?deep=1");
    expect(prd).toContain("bases.desfase");
    expect(prd).toContain("pnpm smoke");
    expect(prd).toContain("secrets.PRD_CRON_SECRET");
    expect(prd).toContain("vars.PRD_URL");
    expect(prd).not.toContain("deploy-checks.yml");
    expect(prd).not.toContain("secrets: inherit");
    expect(prd).not.toMatch(/pnpm (rehearse|pentest|knock|tenancy|capa-datos)/);
    expect(prd).not.toMatch(/DATABASE_URL|secrets\.CRON_SECRET|QA_/);
  });

  it("el job de paridad sólo avisa: sin instalar, sin heredar y fuera del veredicto de QA", () => {
    const paridad = cuerpoDe(yml, "paridad");
    expect(paridad).toContain("run: node scripts/paridad.mjs");
    // En el JOB, no sólo en el paso: un checkout caído o el tope de tiempo
    // pondrían roja la corrida de QA y anularían la marca `ensayo-verde-<árbol>`,
    // que sólo vale con la corrida en `success`.
    const encabezado = paridad.slice(0, paridad.indexOf("\n    steps:"));
    expect(encabezado).toMatch(/^ {4}continue-on-error: true$/m);
    // Sin `needs`: esperar a `dev`, `qa` o `prd` es esperar al ensayo entero y
    // no corre con la corrida cancelada.
    expect(paridad).not.toMatch(/^ {4}needs:/m);
    expect(paridad).not.toMatch(/pnpm|deep=1|secrets: inherit|deploy-checks\.yml|https:/);
    expect(paridad).not.toMatch(/run: .*\$\{\{/);
    // Cada secreto con su nombre, y la URL de prd sólo por la variable del repo.
    expect([...paridad.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]).sort()).toEqual([
      "CRON_SECRET",
      "PRD_CRON_SECRET",
      "QA_CRON_SECRET",
    ]);
    expect(paridad.match(/vars\.\w+/g)).toEqual(["vars.PRD_URL"]);
    // Nadie espera a este job: ni el veredicto de QA ni ningún otro.
    expect(yml.replace(paridad, "")).not.toContain("paridad");
  });

  it("el job de paridad le dice al script qué ambiente se desplegó y con qué commit", () => {
    const job = cuerpoDe(yml, "paridad");
    const ambiente = /^ {10}DEPLOY_AMBIENTE: (.+)$/m.exec(job);
    expect(ambiente).not.toBeNull();
    expect(evaluar(ambiente![1], DEV, "deployment_status")).toBe("dev");
    expect(evaluar(ambiente![1], QA, "deployment_status")).toBe("qa");
    expect(evaluar(ambiente![1], PRD, "deployment_status")).toBe("prd");
    expect(job).toMatch(/^ {10}DEPLOY_SHA: \$\{\{ github\.event\.deployment\.sha \}\}$/m);
  });

  it("las URLs por defecto son las de dev", () => {
    expect(yml).not.toContain("https://claimmix.vercel.app");
    expect(yml.match(/https:\/\/claimmix-dev\.vercel\.app/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  });
});

describe("post-deploy.yml: DEV no repite el ensayo que QA ya pasó", () => {
  const yml = sinComentarios("post-deploy.yml");
  const previo = cuerpoDe(yml, "ensayo_previo");
  const veredicto = cuerpoDe(yml, "qa_veredicto");

  it("`dev` ensaya salvo que la marca o el disparo a mano digan lo contrario", () => {
    const dev = cuerpoDe(yml, "dev");
    expect(dev).toContain("needs: [validar_url, ensayo_previo]");
    expect(dev).toContain(
      "correr_ensayo: ${{ needs.ensayo_previo.outputs.correr != 'false' && github.event.inputs.ensayar != 'false' }}",
    );
    expect(dev).not.toMatch(/needs\.ensayo_previo\.result/);
    // `inputs.ensayar` es null en un deploy, y `null != false` da false en
    // Actions: apagaría el ensayo de cada deploy. Sólo vale el de `github.event`.
    expect(dev.replace(/github\.event\.inputs\.ensayar/g, "")).not.toMatch(/inputs\.ensayar/);
  });

  it("la marca la deja el veredicto verde de QA, después de publicarlo", () => {
    const publicar = veredicto.indexOf("- name: Publicar el veredicto sobre el commit");
    const marca = veredicto.indexOf("name: ensayo-verde-${{ steps.arbol.outputs.arbol }}");
    expect(publicar).toBeGreaterThan(-1);
    expect(marca).toBeGreaterThan(publicar);
    expect(veredicto.slice(publicar)).not.toMatch(/if: .*(always|failure)\(\)/);
  });

  it("busca el mismo nombre que deja QA, y sólo de este repo", () => {
    expect(previo).toContain("actions/artifacts?name=ensayo-verde-$arbol");
    expect(previo).toContain(".workflow_run.head_repository_id == $GITHUB_REPOSITORY_ID");
    expect(previo).toContain("actions/runs/$id");
    expect(previo).toContain(".github/workflows/post-deploy.yml deployment_status success");
  });

  const script = scriptDe(pasoDe(previo, "Buscar la marca de QA"));
  const P = ".github/workflows/post-deploy.yml";
  it.skipIf(!hayBash).each([
    // Una marca de verdad: la dejó el post-deploy de un deploy de QA en verde.
    ["arbol-falso", "7", `${P} deployment_status success`, 0, "false"],
    ["arbol-falso", "", `${P} deployment_status success`, 0, "true"],
    ["", "7", `${P} deployment_status success`, 1, "true"],
    ["arbol-falso", "basura", `${P} deployment_status success`, 0, "true"],
    // Un artefacto con ese nombre lo puede subir cualquier paso de cualquier corrida.
    ["arbol-falso", "7", ".github/workflows/ci.yml pull_request success", 0, "true"],
    ["arbol-falso", "7", `${P} workflow_dispatch success`, 0, "true"],
    ["arbol-falso", "7", `${P} deployment_status failure`, 0, "true"],
    // Con `gh` caído sigue el stdout de `$(... || true)`, pero `origen=$(...) || continue` salta.
    ["arbol-falso", "7", `${P} deployment_status success`, 1, "true"],
  ])("árbol %j, corridas %j, origen %j, gh sale con %i: correr=%s", (arbol, ids, origen, salida, esperado) => {
    const dir = mkdtempSync(join(tmpdir(), "gh-falso-"));
    const gh = join(dir, "gh");
    writeFileSync(
      gh,
      '#!/bin/sh\ncase "$*" in\n  *git/commits*) echo "$FALSO_ARBOL" ;;\n  *actions/artifacts*) echo "$FALSO_HAY" ;;\n  *actions/runs/*) echo "$FALSO_ORIGEN" ;;\nesac\nexit "$FALSO_SALIDA"\n',
    );
    chmodSync(gh, 0o755);
    const salidaGh = join(dir, "salida");
    writeFileSync(salidaGh, "");
    const r = spawnSync("bash", ["-c", script], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}${delimiter}${process.env.PATH}`,
        FALSO_ARBOL: arbol,
        FALSO_HAY: ids,
        FALSO_ORIGEN: origen,
        FALSO_SALIDA: String(salida),
        GITHUB_OUTPUT: salidaGh,
        GITHUB_STEP_SUMMARY: join(dir, "resumen"),
        GITHUB_REPOSITORY: "fake/repo",
        GITHUB_REPOSITORY_ID: "1",
        SHA: "fake-sha",
      },
    });
    expect(r.status).toBe(0);
    expect(readFileSync(salidaGh, "utf8")).toBe(`correr=${esperado}\n`);
    rmSync(dir, { recursive: true, force: true });
  });
});

const hayJq = hayBash && spawnSync("jq", ["-n", "1"], { encoding: "utf8" }).status === 0;

describe("post-deploy.yml: el desfase de prd se mira aunque la salud dé 503", () => {
  const script = scriptDe(pasoDe(cuerpoDe(leer("post-deploy.yml"), "prd"), "Las bases no están desfasadas"));

  const BASES = { name: "bases por cliente", status: "ok", detail: "2 lista(s)" };
  const CUENTA = { name: "modelo", status: "down", detail: "Gemini API error 403 PERMISSION_DENIED — billing" };
  const LENTO = { name: "modelo", status: "down", detail: "The operation was aborted due to timeout" };
  const GMAIL = { name: "gmail", status: "down", detail: "casilla-privada@example.com" };
  const alDia = { desfase: false };
  const atrasada = { desfase: true };

  it.skipIf(!hayJq).each([
    ["todo bien", "200", { checks: [BASES], bases: alDia }, 0, ""],
    ["desfase con 200", "200", { checks: [BASES], bases: atrasada }, 1, "bases.desfase"],
    ["cuenta rechazada, bases al día", "503", { checks: [CUENTA, BASES], bases: alDia }, 0, "::warning::modelo"],
    ["cuenta rechazada y desfase", "503", { checks: [CUENTA, BASES], bases: atrasada }, 1, "bases.desfase"],
    ["modelo caído por otra cosa", "503", { checks: [LENTO, BASES], bases: alDia }, 1, "modelo no anda"],
    ["otro chequeo caído", "503", { checks: [CUENTA, GMAIL, BASES], bases: alDia }, 1, "gmail no anda"],
    ["bases sin medir", "200", { checks: [{ ...BASES, status: "degraded" }] }, 1, "No se pudo medir"],
    ["sin BASE_POR_CLIENTE", "200", { checks: [] }, 0, ""],
    ["llave vencida", "401", { error: "x" }, 1, "contestó 401"],
    ["503 sin cuerpo de salud", "503", { error: "x" }, 1, "no contestó lo esperado"],
  ])("%s", (_caso, codigo, cuerpo, status, dice) => {
    const dir = mkdtempSync(join(tmpdir(), "curl-falso-"));
    const curl = join(dir, "curl");
    writeFileSync(
      curl,
      '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = -o ] && printf %s "$FALSO_CUERPO" > "$2"; shift; done\nprintf %s "$FALSO_CODIGO"\n',
    );
    chmodSync(curl, 0o755);
    // `-e`, como lo corre Actions.
    const r = spawnSync("bash", ["-e", "-c", script], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}${delimiter}${process.env.PATH}`,
        FALSO_CUERPO: JSON.stringify(cuerpo),
        FALSO_CODIGO: codigo,
        CRON_SECRET: "fake",
        PRD_URL: "https://prd.example.com/",
      },
    });
    rmSync(dir, { recursive: true, force: true });
    expect(r.stdout).toContain(dice);
    expect(r.stdout).not.toContain("casilla-privada");
    expect(r.status).toBe(status);
  });
});

describe("las URLs por defecto de los workflows ya no son producción", () => {
  it.each(["post-deploy.yml", "deploy-checks.yml", "barrer-trabados.yml", "load-tests.yml"])(
    "%s no nombra https://claimmix.vercel.app",
    (nombre) => {
      expect(sinComentarios(nombre)).not.toContain("https://claimmix.vercel.app");
    },
  );
});

describe("deploy-checks.yml: el freno del pen test usa la lista de hosts vetados", () => {
  const pentest = cuerpoDe(sinComentarios("deploy-checks.yml"), "pentest");
  const paso = pasoDe(pentest, "¿Se escribe donde no se debe?");

  it("lleva PRD_URL por `env:` para que su host también cuente", () => {
    expect(paso).toContain("PRD_URL: ${{ vars.PRD_URL }}");
  });

  const PRD_HOST = "https://claimmix-prd.vercel.app";
  it.skipIf(!hayBash).each([
    ["https://claimmix-dev.vercel.app", "true", "false", 1],
    ["https://claimmix-dev.vercel.app", "false", "true", 1],
    ["https://CLAIMMIX-dev.vercel.app/", "true", "false", 1],
    ["https://claimmix.vercel.app.", "false", "true", 1],
    [PRD_HOST, "true", "true", 1],
    ["no-es-una-url", "true", "false", 1],
    ["https://claimmix-qa.vercel.app", "true", "true", 0],
    ["https://claimmix-dev.vercel.app", "false", "false", 0],
  ])("URL %s, atacar_agente=%s, pared_propia=%s: sale con %i", (url, agente, pared, esperado) => {
    const r = spawnSync("bash", ["-c", scriptDe(paso)], {
      encoding: "utf8",
      cwd: process.cwd(),
      env: { ...process.env, URL: url, ATACAR_AGENTE: agente, PARED_PROPIA: pared, PRD_URL: "" },
    });
    expect(r.status).toBe(esperado);
    if (esperado !== 0) expect(r.stdout).toContain("::error::");
  });
});

describe("barrer-trabados.yml: prd tiene su cron, su cola y su secreto", () => {
  const yml = sinComentarios("barrer-trabados.yml");
  const CRON_PRD = "23 */2 * * *";

  it("el cron de prd se suma al de dev", () => {
    expect(yml).toContain(`- cron: "${CRON_PRD}"`);
    expect(yml).toContain('- cron: "*/15 * * * *"');
  });

  it("la cola de prd es otra", () => {
    expect(yml).toMatch(/concurrency:\n {2}group: .*'barrer-trabados-prd'.*'barrer-trabados'/);
  });

  it("el job de dev no corre con el cron de prd", () => {
    expect(cuerpoDe(yml, "barrer")).toContain(`if: github.event.schedule != '${CRON_PRD}'`);
  });

  it("el secreto de dev sólo viaja después de mirar el host", () => {
    const barrer = cuerpoDe(yml, "barrer");
    const pasos = barrer.split("\n      - ").filter((p) => p.includes("CRON_SECRET:"));
    expect(pasos).toHaveLength(2);
    for (const p of pasos) expect(p).toContain("if: ${{ !cancelled() && steps.host.outcome == 'success' }}");
    expect(barrer).toMatch(/- name: ¿A dónde apunta esto\?\n {8}id: host\n/);
  });

  it("el job de prd corre sólo con su cron y sólo si hay vars.PRD_URL", () => {
    const prd = cuerpoDe(yml, "prd");
    expect(prd).toContain(`if: github.event.schedule == '${CRON_PRD}' && vars.PRD_URL != ''`);
    expect(prd).toContain("secrets.PRD_CRON_SECRET");
    expect(prd).toContain("vars.PRD_URL");
    expect(prd).toContain("scripts/lib/hosts-vetados.mjs --conocido");
    expect(prd).not.toMatch(/secrets\.(CRON_SECRET|QA_CRON_SECRET)/);
  });

  it("el job de dev no toca el secreto ni la URL de prd", () => {
    expect(cuerpoDe(yml, "barrer")).not.toMatch(/PRD_/);
  });

  it("en prd la salud corre antes del barrido y aunque el barrido falle, como en dev", () => {
    const prd = cuerpoDe(yml, "prd");
    expect(prd).toMatch(/- name: ¿A dónde apunta esto\?\n {8}id: host\n/);
    const salud = pasoDe(prd, "Preguntarle al deploy que alcanza a ver");
    expect(salud).toContain("id: salud");
    expect(salud).toContain("if: ${{ !cancelled() && steps.host.outcome == 'success' }}");
    expect(prd.indexOf("- name: Preguntarle al deploy")).toBeLessThan(prd.indexOf("- name: Pedirle al barredor"));
    expect(pasoDe(prd, "Que significa que esto falle")).toContain("steps.salud.outcome == 'failure'");
  });

  it.each(["barrer", "prd"])("en %s un barrido que no pudo consultar pone el job en rojo", (job) => {
    const barrido = pasoDe(cuerpoDe(yml, job), "Pedirle al barredor que pase");
    expect(barrido).toContain("jq -r '.fallas // 0' respuesta.json");
    expect(barrido).toContain('exit "${rojo}"');
    expect(barrido).toMatch(/resumen\(\) \{\n.*fallas, bases, error\}/);
  });
});

describe("scripts/sync-vercel-env.mjs: sólo carga dev", () => {
  const correr = (...args: string[]) =>
    spawnSync(process.execPath, ["scripts/sync-vercel-env.mjs", ...args], {
      cwd: process.cwd(),
      encoding: "utf8",
    });
  const SOLO_DEV = "sync-vercel-env sólo carga claimmix (dev)";

  it.each([
    [["--project", "claimmix-prd"]],
    [["--project", "claimmix-prd", "--archivo", ".env.local"]],
    [["--project", "claimmix-prd", "--archivo", "./scripts/../.env.local"]],
    [["--project", "claimmix-prd", "--archivo", "tests/fixtures/no-existe-prd-fake.env"]],
    [["--project", "claimmix-qa"]],
    [["--project", "claimmix-qa", "--archivo", ".env.local"]],
    [["--project", "claimmix-qa", "--archivo", "./scripts/../.env.local"]],
    [["--project", "claimmix-qa", "--archivo", "tests/fixtures/no-existe-qa-fake.env"]],
  ])("se niega con %j antes de leer el archivo", (args) => {
    const r = correr(...args);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(SOLO_DEV);
    expect(r.stderr).toContain("scripts/token-remitente.mts --vercel <proyecto>");
    expect(r.stderr).not.toContain("ENOENT");
  });

  it.each([
    [["--project=claimmix-prd"]],
    [["--project=claimmix-qa", "--solo", "GMAIL_CLIENT_ID"]],
    [["--archivo", ".env.prd.local"]],
    [["--archivo", ".env.qa.local"]],
    [["--archivo=.env.prd.local"]],
    [["--archivo", "tests/fixtures/no-existe-fake.env"]],
  ])("se niega con %j: sólo dev y sólo .env.local", (args) => {
    const r = correr(...args);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(SOLO_DEV);
    expect(r.stderr).not.toContain("ENOENT");
  });

  it("se niega a un nombre de proyecto que no es un nombre", () => {
    const r = correr("--project", "claimmix; echo fake");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(SOLO_DEV);
  });

  it.each([
    [["--solo"]],
    [["--solo", "--project", "claimmix-qa"]],
    [["--project", "claimmix-qa", "--solo"]],
    [["--solo=GMAIL_CLIENT_ID"]],
    [["--solo", ","]],
    [["--solo", "FAKE_VAR"]],
    [["--solo", "GMAIL_CLIENT_ID,FAKE_VAR"]],
    [["--solo", "GMAIL_CLIENT_ID;echo fake"]],
  ])("--solo se niega con %j antes de la guarda del proyecto", (args) => {
    const r = correr(...args);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--solo: nombrá una o más de");
  });

  it.each(["claimmix-prd", "claimmix-qa"])("--solo no esquiva la guarda de %s", (proyecto) => {
    const r = correr("--project", proyecto, "--solo", "GMAIL_CLIENT_ID");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(SOLO_DEV);
  });

  it("--solo con nombres de la lista pasa la validación y llega a la guarda del archivo", () => {
    const r = correr(
      "--solo",
      "GMAIL_CLIENT_ID,GMAIL_CLIENT_SECRET",
      "--archivo",
      "tests/fixtures/no-existe-fake.env",
    );
    expect(r.status).toBe(1);
    expect(r.stderr).not.toContain("--solo:");
    expect(r.stderr).toContain(SOLO_DEV);
  });
});
