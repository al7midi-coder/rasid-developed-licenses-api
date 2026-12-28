import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { pool } from '../db/pool.js';

const actorSchema = z.object({
  name: z.string().max(200).optional(),
  email: z.string().email().optional()
}).optional();

const analysisSchema = z.object({
  bridgeProjectsEnabled: z.boolean(),
  bridgeRouteEnabled: z.boolean().default(false),
  bridgeRouteSensitivityM: z.number().int().min(1).max(100).default(25),
  routeEnabled: z.boolean(),
  routeSensitivityM: z.number().int().min(1).max(100),
  routeStreetEnabled: z.boolean(),
  routeStreetSensitivityM: z.number().int().min(1).max(100),
  streetOnlyEnabled: z.boolean(),
  actor: actorSchema
});

const collectorSchema = z.object({
  version: z.string().min(1).max(40),
  extensionId: z.string().regex(/^[a-p]{32}$/i, 'معرف إضافة Chrome غير صالح').optional(),
  bridgeChannel: z.string().min(1).max(120).optional(),
  appsScriptVersion: z.string().min(1).max(40).optional(),
  appsScriptUrl: z.string().url().optional(),
  packageUrl: z.string().url().optional(),
  notes: z.string().max(1000).optional(),
  actor: actorSchema
});

const reporterSchema = z.object({
  name: z.string().min(1).max(200),
  active: z.boolean().default(true),
  department: z.string().min(1).max(200),
  addedAt: z.string().max(80).optional(),
  addedBy: z.string().max(200).optional()
});

const encroachmentSchema = z.object({
  proximityM: z.number().int().min(1).max(500).default(15),
  bridgesEnabled: z.boolean().default(true),
  bridgeSensitivityM: z.number().int().min(1).max(500).default(15),
  bridgeSourceFile: z.string().max(500).optional(),
  bridgeGeojson: z.object({
    type: z.literal('FeatureCollection'),
    features: z.array(z.unknown())
  }).nullable().optional(),
  reporters: z.array(reporterSchema).max(500).default([]),
  specialStreets: z.array(z.string().min(1).max(200)).max(500).default([]),
  actor: actorSchema
});

const routeType = z.enum(['administration', 'main', 'transit', 'bridges']);
const routeSchema = z.object({
  name: z.string().min(1).max(200),
  department: z.string().min(1).max(200),
  sourceFile: z.string().max(500).optional(),
  geojson: z.object({
    type: z.literal('FeatureCollection'),
    features: z.array(z.unknown())
  }),
  actor: actorSchema
});

const scopeLines = z.array(z.object({
  name: z.string().max(300).default(''),
  points: z.array(z.object({ latitude: z.number().finite(), longitude: z.number().finite() })).min(2).max(200000)
})).max(50000);
const scopeMeta = z.object({ label: z.string().max(200), enabled: z.boolean(), thresholdM: z.number().min(1).max(5000), fileName: z.string().max(500).default('') });
const scopesSchema = z.object({
  stamp: z.string().datetime(),
  distanceMeters: z.number().min(1).max(5000).default(50),
  adminFileName: z.string().max(500).default(''),
  scopes: z.object({ transport: scopeMeta.optional(), main: scopeMeta.optional(), bridge: scopeMeta.optional() }).refine(s => Object.keys(s).length > 0),
  layers: z.object({ administration: scopeLines.optional(), transit: scopeLines.optional(), main: scopeLines.optional(), bridges: scopeLines.optional() }),
  actor: actorSchema
});

const analysisDefaults = {
  bridgeProjectsEnabled: true,
  bridgeRouteEnabled: false,
  bridgeRouteSensitivityM: 25,
  routeEnabled: true,
  routeSensitivityM: 25,
  routeStreetEnabled: true,
  routeStreetSensitivityM: 8,
  streetOnlyEnabled: true
};

const encroachmentDefaults = {
  proximityM: 15,
  bridgesEnabled: true,
  bridgeSensitivityM: 15,
  bridgeSourceFile: '',
  bridgeGeojson: null,
  reporters: [],
  specialStreets: []
};

const collectorDefaults = {
  version: '0.24.7',
  bridgeChannel: 'rasid-center-license-lookup-current',
  appsScriptVersion: '0.24.7',
  appsScriptUrl: 'https://script.google.com/macros/s/AKfycbwrCeFugL6G88ZaqGzno5glW2zU2nMpHlHOplxKcq5w8-moVkkfyDLre2V6vXSyBTdC/exec'
};

async function readSettings(code: string) {
  const { rows } = await pool.query<{ settings: Record<string, unknown>; updated_at: string }>(
    `SELECT settings, updated_at FROM developed_licenses.sources WHERE code=$1 LIMIT 1`,
    [code]
  );
  return rows[0] || null;
}

async function writeSettings(code: string, name: string, settings: Record<string, unknown>) {
  const id = randomUUID();
  const { rows } = await pool.query(
    `INSERT INTO developed_licenses.sources(id,code,name,source_type,settings,created_at,updated_at)
     VALUES($1,$2,$3,'governance',$4::jsonb,now(),now())
     ON CONFLICT(code) DO UPDATE SET name=EXCLUDED.name,settings=EXCLUDED.settings,updated_at=now()
     RETURNING id,code,name,settings,updated_at`,
    [id, code, name, JSON.stringify(settings)]
  );
  return rows[0];
}

function mapRoute(row: Record<string, unknown>) {
  const settings = (row.settings || {}) as Record<string, unknown>;
  return {
    id: row.id,
    name: settings.name || row.name,
    department: settings.department || '',
    layer_type: settings.layerType || '',
    source_file: settings.sourceFile || '',
    geojson: settings.geojson || null,
    active: true,
    updated_at: row.updated_at,
    updated_by: settings.actor || {}
  };
}

export async function governanceRoutes(app: FastifyInstance) {
  app.get('/analysis-settings', async () => {
    const saved = await readSettings('governance:analysis');
    return {
      ok: true,
      settings: { ...analysisDefaults, ...(saved?.settings || {}), updatedAt: saved?.updated_at || null }
    };
  });

  app.put('/analysis-settings', async request => {
    const body = analysisSchema.parse(request.body);
    const saved = await writeSettings('governance:analysis', 'Developed License Analysis Settings', {
      ...body,
      updatedAt: new Date().toISOString()
    });
    return { ok: true, settings: saved.settings };
  });

  app.get('/route-layers', async () => {
    const { rows } = await pool.query(
      `SELECT id,code,name,settings,updated_at
       FROM developed_licenses.sources
       WHERE code LIKE 'governance:route:%'
       ORDER BY code`
    );
    return { ok: true, rows: rows.map(mapRoute) };
  });

  app.put('/route-layers/:layerType', async request => {
    const layerType = routeType.parse((request.params as { layerType: string }).layerType);
    const body = routeSchema.parse(request.body);
    const saved = await writeSettings(`governance:route:${layerType}`, `Route Layer ${layerType}`, {
      ...body,
      layerType,
      updatedAt: new Date().toISOString()
    });
    return { ok: true, row: mapRoute(saved) };
  });

  // The department boundaries from the collector's Settings, so the server-side collector classifies with the same ones.
  // Anyone may read which files and distances are in force; the geometry itself goes only to a caller with the admin token.
  app.get('/collector-scopes', async request => {
    const saved = await readSettings('governance:collector-scopes');
    const { layers, ...meta } = (saved?.settings || {}) as Record<string, unknown>;
    const full = Boolean(config.API_ADMIN_TOKEN) && request.headers.authorization === `Bearer ${config.API_ADMIN_TOKEN}`;
    return { ok: true, saved: Boolean(saved), ...meta, ...(full ? { layers: layers || {} } : {}) };
  });

  app.put('/collector-scopes', async request => {
    const body = scopesSchema.parse(request.body);
    const saved = await readSettings('governance:collector-scopes');
    // Two browsers may hold different settings: the latest edit wins, whichever page happens to be opened last.
    if (saved && String(saved.settings.stamp) >= body.stamp) return { ok: true, stored: false, stamp: saved.settings.stamp };
    await writeSettings('governance:collector-scopes', 'Collector Department Scopes', body);
    return { ok: true, stored: true, stamp: body.stamp };
  });

  app.get('/encroachments', async () => {
    const saved = await readSettings('governance:encroachments');
    return {
      ok: true,
      settings: { ...encroachmentDefaults, ...(saved?.settings || {}), updatedAt: saved?.updated_at || null }
    };
  });

  app.put('/encroachments', async request => {
    const body = encroachmentSchema.parse(request.body);
    const saved = await writeSettings('governance:encroachments', 'Encroachments Analysis Settings', {
      ...body,
      reporters: body.reporters.map(item => ({
        ...item,
        addedAt: item.addedAt || new Date().toISOString()
      })),
      updatedAt: new Date().toISOString()
    });
    return { ok: true, settings: saved.settings };
  });

  app.get('/collector', async () => {
    const saved = await readSettings('governance:collector');
    return {
      ok: true,
      collector: { ...collectorDefaults, ...(saved?.settings || {}), updatedAt: saved?.updated_at || null }
    };
  });

  app.put('/collector', async request => {
    const body = collectorSchema.parse(request.body);
    const saved = await writeSettings('governance:collector', 'Rasid License Collector Governance', {
      ...body,
      bridgeChannel: body.bridgeChannel || 'rasid-center-license-lookup-current',
      updatedAt: new Date().toISOString()
    });
    return { ok: true, collector: saved.settings };
  });
}
