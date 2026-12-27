import fs from 'fs';

const configPath = './database/groupconfig.json';
const warnsPath = './database/warns.json';

function loadJSON(filePath) {
    try {
        if (!fs.existsSync(filePath)) return {};
        const raw = fs.readFileSync(filePath, 'utf-8');
        return JSON.parse(raw || '{}');
    } catch (err) {
        console.warn(`⚠️ Gagal membaca ${filePath}:`, err.message);
        return {};
    }
}

function saveJSON(filePath, data) {
    try {
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
    } catch (err) {
        console.error(`❌ Gagal menyimpan ${filePath}:`, err.message);
    }
}

// Data utama
let groupConfig = loadJSON(configPath);
let warns = loadJSON(warnsPath);

// Getter terbaru (agar selalu fresh jika diperlukan)
function getGroupConfig() {
    return loadJSON(configPath);
}

function getWarns() {
    return loadJSON(warnsPath);
}

// Save
function saveGroupConfig(data = groupConfig) {
    saveJSON(configPath, data);
}

function saveWarnsConfig(data = warns) {
    saveJSON(warnsPath, data);
}

export {
    groupConfig,
    warns,
    getGroupConfig,
    getWarns,
    saveGroupConfig,
    saveWarnsConfig
};
