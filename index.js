const { 
    default: makeWASocket, 
    useMultiFileAuthState, 
    DisconnectReason 
} = require("@whiskeysockets/baileys");
const express = require("express");
const cors = require("cors");
const pino = require("pino");
const { Boom } = require("@hapi/boom");
const fs = require("fs");
const path = require("path");

const app = express();
app.use(express.json());
app.use(cors());

const sessions = new Map();
const qrCodes = new Map();

async function getSession(userId) {
    if (sessions.has(userId)) return sessions.get(userId);

    const sessionDir = path.join(__dirname, "sessions", `auth_info_${userId}`);
    if (!fs.existsSync(sessionDir)) {
        fs.mkdirSync(sessionDir, { recursive: true });
    }

    const { state, saveCreds } = await useMultiFileAuthState(sessionDir);

    const sock = makeWASocket({
        auth: state,
        printQRInTerminal: false,
        logger: pino({ level: "silent" }),
    });

    sock.ev.on("connection.update", (update) => {
        const { connection, lastDisconnect, qr } = update;
        
        if (qr) {
            qrCodes.set(userId, qr);
        }

        if (connection === "close") {
            const shouldReconnect = (lastDisconnect.error instanceof Boom)?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log(`Sessão ${userId} fechada. Reconectando:`, shouldReconnect);
            qrCodes.delete(userId);
            sessions.delete(userId);
            if (shouldReconnect) {
                getSession(userId);
            }
        } else if (connection === "open") {
            console.log(`Sessão ${userId} conectada!`);
            qrCodes.delete(userId);
            sessions.set(userId, sock);
        }
    });

    sock.ev.on("creds.update", saveCreds);
    sessions.set(userId, sock);
    return sock;
}

// Inicializar sessões existentes
const sessionsRoot = path.join(__dirname, "sessions");
if (fs.existsSync(sessionsRoot)) {
    fs.readdirSync(sessionsRoot).forEach(dir => {
        if (dir.startsWith("auth_info_")) {
            const userId = dir.replace("auth_info_", "");
            getSession(userId);
        }
    });
}

// API Endpoints
app.get("/status/:userId", async (req, res) => {
    const { userId } = req.params;
    const sock = sessions.get(userId);
    const qr = qrCodes.get(userId);
    
    if (sock && !qr) {
        res.json({ status: "conectado" });
    } else {
        if (!sock) getSession(userId);
        res.json({ status: "desconectado", qr: qr || null });
    }
});

app.post("/send-message", async (req, res) => {
    const { userId, number, message } = req.body;
    const sock = sessions.get(userId.toString());

    if (!sock) {
        return res.status(400).json({ error: "WhatsApp não conectado para este usuário." });
    }

    try {
        const jid = number.replace(/\D/g, "") + "@s.whatsapp.net";
        await sock.sendMessage(jid, { text: message });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Servidor Multi-Sessão rodando na porta ${PORT}`);
});
