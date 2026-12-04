const { createHash } = require('node:crypto');

const graveSheet = 'https://docs.google.com/spreadsheets/d/1TbM4AzOCczRc_5nSlQY3iT5aOYXSAb2W5PTqjNJYx_U/export?format=csv&gid=0';
const shrineSheet = 'https://docs.google.com/spreadsheets/d/18KqyTFMNp_1hm4hQObfc7b8HtmsLLD6jkievCvYkF4U/export?format=csv&gid=';
const shrineGids = [
    '0', '1535376381', '229682585', '520701169', '2030583334', '1552740471', '1389251803', '1632293714',
    '1118900454', '562787330', '931770250', '63868212', '2130958121', '256922227', '2097412071',
    '1054116265', '1299177025', '1439180598', '413166391', '1756903717', '164496961', '2077216878',
    '1022296475', '1621758412', '1552883430', '304395981', '1114052683', '673908648',
    '1869183334', '52622078', '763440068', '598118087', '65569213', '954278689', '1006110729',
    '1948432892', '434483961', '989976984', '1252658950', '1937625546', '513652196', '1896480892',
    '1853329247', '436425650', '665842120', '63107693', '137885224'
];

const graveColumns = [
    'so_tt', 'ho_va_ten', 'nam_sinh', 'que_quan', 'hang', 'so_mo', 'don_vi',
    'ngay_hy_sinh', 'noi_hy_sinh', 'tieu_su', 'khu_lo'
];
const shrineColumns = [
    'so_tt', 'ho_va_ten', 'nam_sinh', 'que_quan', 'nam_hy_sinh', 'don_vi',
    'danh_hieu', 'board', '"row"', 'col', 'tieu_su'
];
const graveIdentity = ['ho_va_ten', 'nam_sinh', 'que_quan', 'hang', 'so_mo', 'don_vi', 'ngay_hy_sinh', 'noi_hy_sinh'];
const shrineIdentity = ['ho_va_ten', 'nam_sinh', 'que_quan', 'nam_hy_sinh', 'don_vi', 'board', '"row"', 'col'];

async function initializeDatabase(pool) {
    // Một truy vấn nhiều câu lệnh chạy trong cùng giao dịch. Khóa tránh tạo bảng đồng thời khi khởi động.
    await pool.query(`
        SELECT pg_advisory_xact_lock(148032, 0);
        CREATE TABLE IF NOT EXISTS danh_sach_liet_si (
            id_db SERIAL PRIMARY KEY,
            so_tt TEXT, ho_va_ten TEXT, nam_sinh TEXT, que_quan TEXT,
            hang TEXT, so_mo TEXT, don_vi TEXT, ngay_hy_sinh TEXT, noi_hy_sinh TEXT, tieu_su TEXT
        );
        ALTER TABLE danh_sach_liet_si ADD COLUMN IF NOT EXISTS khu_lo TEXT;
        CREATE TABLE IF NOT EXISTS danh_sach_trong_den (
            id_db SERIAL PRIMARY KEY,
            so_tt TEXT, ho_va_ten TEXT, nam_sinh TEXT, que_quan TEXT,
            nam_hy_sinh TEXT, don_vi TEXT, danh_hieu TEXT,
            board TEXT, "row" TEXT, col TEXT, tieu_su TEXT
        );
        CREATE TABLE IF NOT EXISTS martyr_record_ids (
            collection TEXT NOT NULL,
            source_key TEXT NOT NULL,
            record_id INTEGER NOT NULL,
            PRIMARY KEY (collection, source_key),
            UNIQUE (collection, record_id)
        );
        CREATE TABLE IF NOT EXISTS shrine_tab_counts (
            gid TEXT PRIMARY KEY,
            record_count INTEGER NOT NULL CHECK (record_count >= 0)
        );
        CREATE INDEX IF NOT EXISTS idx_liet_si_ten ON danh_sach_liet_si (ho_va_ten);
        CREATE INDEX IF NOT EXISTS idx_den_ten ON danh_sach_trong_den (ho_va_ten);
    `);
}

function parseCSV(text) {
    const records = [];
    let record = [];
    let field = '';
    let quoted = false;
    let closedQuote = false;

    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (quoted) {
            if (char === '"' && text[i + 1] === '"') {
                field += '"';
                i++;
            } else if (char === '"') {
                quoted = false;
                closedQuote = true;
            } else {
                field += char;
            }
        } else if (char === ',' || char === '\n' || char === '\r') {
            record.push(field.trim());
            field = '';
            closedQuote = false;
            if (char !== ',') {
                if (char === '\r' && text[i + 1] === '\n') i++;
                records.push(record);
                record = [];
            }
        } else if (char === '"' && !field && !closedQuote) {
            quoted = true;
        } else if (char === '"' || closedQuote) {
            throw new Error('Dấu ngoặc kép không hợp lệ trong CSV');
        } else {
            field += char;
        }
    }

    if (quoted) throw new Error('CSV kết thúc trong trường có dấu ngoặc kép');
    if (record.length || field || closedQuote) records.push([...record, field.trim()]);
    return records;
}

function normalizeHeader(header) {
    return header.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd').replace(/[^a-z0-9]/g, '');
}

async function fetchCSV(url, sheetName) {
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const text = (await response.text()).replace(/^\uFEFF/, '');
        const [header, ...rows] = parseCSV(text);
        if (!header?.map(normalizeHeader).some(name => name === 'hovaten' || name === 'hoten')) {
            throw new Error('Không tìm thấy tiêu đề Họ và tên trong CSV');
        }
        return { header: header.map(normalizeHeader), rows };
    } catch (error) {
        throw new Error(`Không đọc được Google Sheets (${sheetName}): ${error.message}`, { cause: error });
    }
}

async function readGraveRows() {
    const { header, rows } = await fetchCSV(graveSheet, 'mộ phần');
    const areaHeaders = ['khulo', 'khu', 'lo'];
    const [areaIndex, khuIndex, loIndex] = areaHeaders.map(name => header.indexOf(name));
    const sourceIdIndex = header.indexOf('mahoso');
    const legacyIndexes = header.map((_, index) => index)
        .filter(index => index !== sourceIdIndex && !areaHeaders.includes(header[index]));
    const fieldIndexes = legacyIndexes.slice(0, graveColumns.length - 1);
    if (fieldIndexes.length < graveColumns.length - 1 || !['hovaten', 'hoten'].includes(header[fieldIndexes[1]])) {
        throw new Error('Cấu trúc cột của Sheet mộ phần đã thay đổi');
    }

    return rows.filter(row => row[fieldIndexes[1]]).map(row => ({
        sourceId: row[sourceIdIndex] || '',
        fields: [
            ...fieldIndexes.map(index => row[index] || ''),
            row[areaIndex] || [row[khuIndex], row[loIndex]].filter(Boolean).join(' / ')
        ]
    }));
}

async function readShrineTabs() {
    const tabs = [];
    for (const gid of shrineGids) {
        const { header, rows } = await fetchCSV(shrineSheet + gid, `đền thờ, gid ${gid}`);
        const sourceIdIndex = header.indexOf('mahoso');
        const baseIndexes = header.map((_, index) => index).filter(index => index !== sourceIdIndex);
        const [ordinal, name, birth, home, death, unit, rowIndex, col] = baseIndexes;
        if (!['hovaten', 'hoten'].includes(header[name])) {
            throw new Error(`Cấu trúc cột của Sheet đền thờ đã thay đổi (gid ${gid})`);
        }
        const fieldIndexes = [ordinal, name, birth, home, death, unit, header.indexOf('danhhieu'),
            header.indexOf('bang'), rowIndex, col, header.indexOf('tieusu')];
        const records = [];
        for (const row of rows) {
            if (row[name]) {
                records.push({
                    sourceId: row[sourceIdIndex] || '',
                    fields: fieldIndexes.map(index => row[index] || '')
                });
            }
        }
        tabs.push({ gid, records });
    }
    return tabs;
}

async function checkShrineTabs(client, tabs) {
    const emptyGids = new Set(tabs.filter(tab => !tab.records.length).map(tab => tab.gid));
    if (!emptyGids.size) return null;

    const { rows: previousCounts } = await client.query('SELECT gid, record_count FROM shrine_tab_counts');
    const missingGids = previousCounts.filter(tab => emptyGids.has(tab.gid) && tab.record_count > 0)
        .map(tab => tab.gid);
    if (missingGids.length) {
        throw new Error(`Tab đền thờ ${missingGids.join(', ')} đột ngột không còn hồ sơ. Dừng đồng bộ để giữ dữ liệu cũ.`);
    }

    // Khi nâng cấp, chưa biết hồ sơ cũ thuộc tab nào. Chỉ chấp nhận tab trống nếu không phải xóa hồ sơ cũ.
    return previousCounts.length ? null
        : `Chưa có lịch sử cho tab đền thờ trống (${[...emptyGids].join(', ')}). Đồng bộ sẽ xóa hồ sơ đang lưu.`;
}

async function saveShrineTabCounts(client, tabs) {
    await client.query('DELETE FROM shrine_tab_counts');
    await client.query(`
        INSERT INTO shrine_tab_counts (gid, record_count)
        SELECT * FROM unnest($1::text[], $2::integer[])
    `, [tabs.map(tab => tab.gid), tabs.map(tab => tab.records.length)]);
}

function hash(value) {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function groupByIdentity(records, identityIndexes) {
    const groups = new Map();
    for (const record of records) {
        const normalized = record.fields.map(field => (field ?? '').normalize('NFC')
            .trim().toLowerCase().replace(/\s+/g, ' '));
        const identity = hash(identityIndexes.map(index => normalized[index]));
        const group = groups.get(identity) ?? [];
        // Số thứ tự chỉ để sắp xếp, không tham gia nhận diện hoặc so sánh hồ sơ trùng.
        group.push({ ...record, details: hash(normalized.slice(1)) });
        groups.set(identity, group);
    }
    return groups;
}

async function loadLegacyIds(client, table, columns, identityIndexes) {
    const { rows } = await client.query(`SELECT id_db, ${columns.join(', ')} FROM ${table} ORDER BY id_db`);
    const records = rows.map(row => {
        // Bộ nhập cũ đặt số bảng vào Danh hiệu khi tab đền thờ thiếu cột Tiểu sử.
        const legacy = !row.board && /^\d+$/.test(row.danh_hieu ?? '')
            ? { ...row, board: row.danh_hieu, danh_hieu: row.tieu_su, tieu_su: '' }
            : row;
        return {
            id: row.id_db,
            fields: columns.map(column => legacy[column.replaceAll('"', '')])
        };
    });
    const legacyIds = new Map();
    for (const [identity, group] of groupByIdentity(records, identityIndexes)) {
        if (group.some(record => record.details !== group[0].details)) continue;
        group.forEach((record, index) => legacyIds.set(`profile:${identity}:${index + 1}`, record.id));
    }
    if (records.length) {
        await client.query(`
            SELECT setval(pg_get_serial_sequence($1, 'id_db'),
                GREATEST(nextval(pg_get_serial_sequence($1, 'id_db')), $2::bigint))
        `, [table, records.at(-1).id]);
    }
    return legacyIds;
}

function identifyIncoming(rows, identityIndexes, knownKeys, legacyIds) {
    const records = [];
    const keys = new Set();
    for (const [identity, group] of groupByIdentity(rows, identityIndexes)) {
        const unkeyed = group.filter(record => !record.sourceId);
        if (unkeyed.some(record => record.details !== unkeyed[0].details)) {
            throw new Error('Có hồ sơ trùng thông tin nhận diện. Cần điền Mã hồ sơ riêng cho các dòng này.');
        }

        let duplicateIndex = 0;
        for (const { sourceId, fields } of group) {
            const firstProfileKey = `profile:${identity}:1`;
            const sourceKey = sourceId
                ? `source:${hash(sourceId.normalize('NFC'))}`
                : `profile:${identity}:${++duplicateIndex}`;
            if (keys.has(sourceKey)) throw new Error('Mã hồ sơ phải duy nhất trong từng danh sách.');
            keys.add(sourceKey);

            // Gắn mã từ Sheet vào một hồ sơ cũ khi thông tin nhận diện khớp duy nhất.
            const canAdopt = sourceId && group.length === 1 && !knownKeys.has(sourceKey)
                && !knownKeys.has(`profile:${identity}:2`) && !legacyIds.has(`profile:${identity}:2`);
            const previousKey = canAdopt && knownKeys.has(firstProfileKey) ? firstProfileKey : null;
            const legacyKey = sourceId && canAdopt ? firstProfileKey : sourceKey;
            records.push({
                source_key: sourceKey,
                previous_key: previousKey,
                legacy_id: legacyIds.get(legacyKey) ?? null,
                fields
            });
        }
    }
    return records;
}

async function saveRows(client, table, columns, identityColumns, rows, rejectDeletionReason = null) {
    const identityIndexes = identityColumns.map(column => columns.indexOf(column));
    const registered = await client.query('SELECT source_key FROM martyr_record_ids WHERE collection = $1', [table]);
    const knownKeys = new Set(registered.rows.map(row => row.source_key));
    const legacyIds = knownKeys.size ? new Map() : await loadLegacyIds(client, table, columns, identityIndexes);
    const records = identifyIncoming(rows, identityIndexes, knownKeys, legacyIds);
    const params = [table, JSON.stringify(records)];
    const incoming = `jsonb_to_recordset($2::jsonb)
        AS incoming(source_key TEXT, previous_key TEXT, legacy_id INTEGER, fields JSONB)`;

    await client.query(`
        UPDATE martyr_record_ids AS registered
        SET source_key = incoming.source_key
        FROM ${incoming}
        WHERE registered.collection = $1 AND registered.source_key = incoming.previous_key
    `, params);
    await client.query(`
        INSERT INTO martyr_record_ids (collection, source_key, record_id)
        SELECT $1, incoming.source_key,
            COALESCE(incoming.legacy_id, nextval(pg_get_serial_sequence($1, 'id_db')))
        FROM ${incoming}
        WHERE NOT EXISTS (
            SELECT 1 FROM martyr_record_ids AS registered
            WHERE registered.collection = $1 AND registered.source_key = incoming.source_key
        )
    `, params);

    const fields = columns.map((_, index) => `incoming.fields->>${index}`).join(', ');
    const assignments = columns.map(column => `${column} = EXCLUDED.${column}`).join(', ');
    const saved = await client.query(`
        INSERT INTO ${table} (id_db, ${columns.join(', ')})
        SELECT registered.record_id, ${fields}
        FROM ${incoming}
        JOIN martyr_record_ids AS registered USING (source_key)
        WHERE registered.collection = $1
        ON CONFLICT (id_db) DO UPDATE SET ${assignments}
        RETURNING id_db
    `, params);
    const retainedIds = [saved.rows.map(row => row.id_db)];
    const omittedRows = `FROM ${table} WHERE NOT (id_db = ANY($1::int[]))`;
    if (rejectDeletionReason) {
        const { rows: [check] } = await client.query(`SELECT EXISTS (SELECT 1 ${omittedRows}) AS would_delete`,
            retainedIds);
        if (check.would_delete) throw new Error(rejectDeletionReason);
    }
    // Xóa hồ sơ đã rút khỏi nguồn, nhưng giữ ánh xạ để ID cũ không sang hồ sơ khác.
    await client.query(`DELETE ${omittedRows}`, retainedIds);
}

async function syncData(pool) {
    const client = await pool.connect();
    try {
        // Khóa phiên ngăn hai máy chủ cùng tải và ghi hai phiên bản của dữ liệu.
        const lock = await client.query('SELECT pg_try_advisory_lock(148032, 1) AS acquired');
        if (!lock.rows[0].acquired) return null;

        const graves = await readGraveRows();
        const shrineTabs = await readShrineTabs();
        const shrine = shrineTabs.flatMap(tab => tab.records);
        if (!graves.length || !shrine.length) throw new Error('Một danh sách liệt sĩ không có dữ liệu');

        await client.query('BEGIN');
        try {
            const rejectDeletionReason = await checkShrineTabs(client, shrineTabs);
            await saveRows(client, 'danh_sach_liet_si', graveColumns, graveIdentity, graves);
            await saveRows(client, 'danh_sach_trong_den', shrineColumns, shrineIdentity, shrine, rejectDeletionReason);
            await saveShrineTabCounts(client, shrineTabs);
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        }
        return { graves: graves.length, shrine: shrine.length };
    } finally {
        // Đóng kết nối để PostgreSQL luôn giải phóng khóa phiên, kể cả khi đồng bộ lỗi.
        client.release(true);
    }
}

module.exports = { initializeDatabase, syncData };
