import express from "express";
import cors from "cors";
import {validateShape, verifyGame} from "./verify";
import {hashIp, storeLoss} from "./storage";

const app = express();
app.set("trust proxy", true);
app.use(express.json({limit: "64kb"}));

// CORS: only the deployed site may call this endpoint from a browser.
const allowedOrigin = process.env.ALLOWED_ORIGIN || "*";
app.use(cors({origin: allowedOrigin, methods: ["POST", "OPTIONS"]}));

// Cheap per-IP fixed-window rate limit. Replay verification is the real defense;
// this just blunts spam. Per-instance only (acceptable for a low-volume signal).
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = Number(process.env.RATE_LIMIT || 20);
const hits = new Map<string, {count: number; resetAt: number}>();

function rateLimited(ipHash: string): boolean {
    const now = Date.now();
    const entry = hits.get(ipHash);
    if (!entry || now > entry.resetAt) {
        hits.set(ipHash, {count: 1, resetAt: now + WINDOW_MS});
        return false;
    }
    entry.count++;
    return entry.count > MAX_PER_WINDOW;
}

app.get("/healthz", (_req, res) => {
    res.status(200).send("ok");
});

app.post("/losses", async (req, res) => {
    const ip = (req.ip || "unknown").toString();
    const ipHash = hashIp(ip);

    if (rateLimited(ipHash)) {
        res.status(429).json({error: "rate limited"});
        return;
    }

    const validated = validateShape(req.body);
    if ("error" in validated) {
        res.status(400).json({error: validated.error});
        return;
    }

    try {
        const result = await verifyGame(validated);
        if (!result.ok) {
            res.status(400).json({error: "verification failed", reason: result.reason});
            return;
        }

        const inserted = await storeLoss({
            record: validated,
            humanScore: result.humanScore,
            modelScore: result.modelScore,
            ipHash,
        });

        res.status(inserted ? 201 : 200).json({stored: inserted});
    } catch (e) {
        console.error("Error handling /losses:", e);
        res.status(500).json({error: "internal error"});
    }
});

const port = Number(process.env.PORT || 8080);
app.listen(port, () => {
    console.log(`Telemetry server listening on :${port}`);
});
