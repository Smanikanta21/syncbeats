import { Router, Request, Response } from 'express';
import path from 'path';
import fs from 'node:fs/promises';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import prisma from '../db/prisma';
import { PrismaClient } from '@prisma/client';

// Share the application pool unless an operator configured a separate database.
const telemetryUrl = process.env.TELEMETRY_DATABASE_URL;
const telemetryPrisma = telemetryUrl && telemetryUrl !== process.env.DATABASE_URL
  ? new PrismaClient({ datasources: { db: { url: telemetryUrl } } })
  : prisma;

// Devices on one Wi-Fi network share an address. Cap total work and let each
// session report independently, including after a Socket.IO reconnection.
const addressLimit = rateLimit({ windowMs: 10_000, limit: 30, legacyHeaders: false });
const sessionLimit = rateLimit({
  windowMs: 9000, limit: 1, legacyHeaders: false,
  keyGenerator: req => JSON.stringify([ipKeyGenerator(req.ip ?? ''), req.body.sessionId]),
  message: { error: 'Please wait before sending another session report.' },
});

// ── Payload shape (mirrors useSyncTelemetry.ts on the frontend) ──────────────
interface SyncTelemetryPayload {
  sessionId:        string;
  roomId:           string;
  userId?:          string;
  deviceType?:      string;
  os?:              string;
  exactModel?:      string;
  userAgent?:       string;
  networkQuality:   string;
  rttMedianMs:      number;
  rttJitterMs:      number;
  rttSamples:       number[];
  clockOffsetMs:    number;
  driftSamples:     number[];
  driftMeanMs:      number;
  driftMaxMs:       number;
  correctionTier:   string;
  correctionsCount: number;
  playbackRate:     number;
  audioUnlocked:    boolean;
  tabVisible:       boolean;
  sessionAgeSecs:   number;
  participantCount: number;
}

function isValidPayload(b: any): b is SyncTelemetryPayload {
  return (
    b !== null && typeof b === 'object' &&
    typeof b.sessionId        === 'string' && b.sessionId.length > 0 && b.sessionId.length <= 128 &&
    typeof b.roomId           === 'string' && b.roomId.length > 0 &&
    typeof b.networkQuality   === 'string' &&
    typeof b.rttMedianMs      === 'number' &&
    typeof b.rttJitterMs      === 'number' &&
    Array.isArray(b.rttSamples) &&
    typeof b.clockOffsetMs    === 'number' &&
    Array.isArray(b.driftSamples) &&
    typeof b.driftMeanMs      === 'number' &&
    typeof b.driftMaxMs       === 'number' &&
    typeof b.correctionTier   === 'string' &&
    typeof b.correctionsCount === 'number' &&
    typeof b.playbackRate     === 'number' &&
    typeof b.audioUnlocked    === 'boolean' &&
    typeof b.tabVisible       === 'boolean' &&
    typeof b.sessionAgeSecs   === 'number' &&
    typeof b.participantCount === 'number'
  );
}

export function createTelemetryRoutes(): Router {
  const router = Router();

  router.post('/sync', addressLimit, (req, res, next) => {
    if (!isValidPayload(req.body)) {
      res.status(400).json({ error: 'Invalid telemetry payload' });
      return;
    }
    next();
  }, sessionLimit, async (req: Request, res: Response) => {
    const body: SyncTelemetryPayload = req.body;
    try {
      await telemetryPrisma.syncTelemetry.create({
        data: {
          sessionId:        body.sessionId,
          roomId:           body.roomId,
          userId:           body.userId ?? null,
          deviceType:       body.deviceType ?? null,
          os:               body.os ?? null,
          exactModel:       body.exactModel ?? null,
          userAgent:        body.userAgent ?? null,
          networkQuality:   body.networkQuality,
          rttMedianMs:      body.rttMedianMs,
          rttJitterMs:      body.rttJitterMs,
          rttSamples:       body.rttSamples,
          clockOffsetMs:    body.clockOffsetMs,
          driftSamples:     body.driftSamples,
          driftMeanMs:      body.driftMeanMs,
          driftMaxMs:       body.driftMaxMs,
          correctionTier:   body.correctionTier,
          correctionsCount: body.correctionsCount,
          playbackRate:     body.playbackRate,
          audioUnlocked:    body.audioUnlocked,
          tabVisible:       body.tabVisible,
          sessionAgeSecs:   body.sessionAgeSecs,
          participantCount: body.participantCount,
        },
      });

      res.status(201).json({ ok: true });
    } catch (err) {
      console.error('[Telemetry] Failed to store batch:', err);
      // Don't expose DB errors to the client — telemetry is best-effort
      res.status(500).json({ error: 'Storage failed' });
    }
  });

  router.post('/log', addressLimit, async (req: Request, res: Response) => {
    const { device, msg } = req.body;
    try {
      const logDir = process.env.LOGS_DIR || path.join(process.cwd(), 'logs');
      await fs.mkdir(logDir, { recursive: true });
      const logPath = path.join(logDir, 'device_logs.txt');
      await fs.appendFile(logPath, `[${device}] ${msg}\n`);
    } catch {
      // Ignore logging failure in container
    }
    res.json({ ok: true });
  });

  return router;
}
