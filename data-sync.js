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
    const legacyIndexes = header.map((_, index) => index).filter(index => !areaHeaders.includes(header[index]));
    const fieldIndexes = legacyIndexes.slice(0, graveColumns.length - 1);
    if (fieldIndexes.length < graveColumns.length - 1 || !['hovaten', 'hoten'].includes(header[fieldIndexes[1]])) {
        throw new Error('Cấu trúc cột của Sheet mộ phần đã thay đổi');
    }

    return rows.filter(row => row[fieldIndexes[1]]).map(row => [
        ...fieldIndexes.map(index => row[index] || ''),
        row[areaIndex] || [row[khuIndex], row[loIndex]].filter(Boolean).join(' / ')
    ]);
}

async function readShrineRows() {
    const records = [];
    for (const gid of shrineGids) {
        const { header, rows } = await fetchCSV(shrineSheet + gid, `đền thờ, gid ${gid}`);
        if (!['hovaten', 'hoten'].includes(header[1])) {
            throw new Error(`Cấu trúc cột của Sheet đền thờ đã thay đổi (gid ${gid})`);
        }
        const fieldIndexes = [0, 1, 2, 3, 4, 5, header.indexOf('danhhieu'), header.indexOf('bang'), 6, 7, header.indexOf('tieusu')];
        for (const row of rows) {
            if (row[1]) records.push(fieldIndexes.map(index => row[index] || ''));
        }
    }
    return records;
}

async function insertRows(client, table, columns, rows) {
    const fields = columns.map((_, index) => `fields->>${index}`).join(', ');
    await client.query(`
        INSERT INTO ${table} (${columns.join(', ')})
        SELECT ${fields}
        FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS source(fields, position)
        ORDER BY position
    `, [JSON.stringify(rows)]);
}

async function syncData(pool) {
    const client = await pool.connect();
    try {
        // Khóa phiên ngăn hai máy chủ cùng tải và ghi hai phiên bản của dữ liệu.
        const lock = await client.query('SELECT pg_try_advisory_lock(148032, 1) AS acquired');
        if (!lock.rows[0].acquired) return null;

        const graves = await readGraveRows();
        const shrine = await readShrineRows();
        if (!graves.length || !shrine.length) throw new Error('Một danh sách liệt sĩ không có dữ liệu');

        await client.query('BEGIN');
        try {
            await client.query('TRUNCATE danh_sach_liet_si, danh_sach_trong_den RESTART IDENTITY');
            await insertRows(client, 'danh_sach_liet_si', graveColumns, graves);
            await insertRows(client, 'danh_sach_trong_den', shrineColumns, shrine);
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
