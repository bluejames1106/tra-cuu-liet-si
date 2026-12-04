// --- KHỞI TẠO THƯ VIỆN & CẤU HÌNH BAN ĐẦU ---
const express = require('express'); // Nhập framework Express để xây dựng ứng dụng web và API server
const { Pool } = require('pg'); // Nhập thư viện pg (Pool) để kết nối và thao tác với cơ sở dữ liệu PostgreSQL
const cors = require('cors'); // Nhập middleware CORS cho phép các tên miền khác nhau gọi API tới server
const { readFileSync } = require('node:fs');
const path = require('path'); // Nhập thư viện path của Node.js để xử lý đường dẫn thư mục và tập tin
const http = require('http'); // Nhập thư viện http gốc để tạo HTTP server chạy chung với Express
const { Server } = require('socket.io'); // Nhập thư viện Socket.io để làm tính năng đếm người online thời gian thực
const { timingSafeEqual } = require('node:crypto');
const { isIP } = require('node:net');
const { initializeDatabase, syncData } = require('./data-sync');

const app = express(); // Khởi tạo ứng dụng Express
const server = http.createServer(app); // Tạo HTTP server dựa trên ứng dụng Express
const io = new Server(server); // Gắn Socket.io vào HTTP server

const port = process.env.PORT || 3000; // Đặt cổng chạy server, lấy từ biến môi trường của cloud hoặc mặc định là 3000

const trustedProxies = (process.env.TRUST_PROXY || '').split(',').map(proxy => proxy.trim()).filter(Boolean);
if (trustedProxies.length) app.set('trust proxy', trustedProxies);

app.use(cors()); // Cho phép tất cả các nguồn gửi yêu cầu CORS tới server này
app.use(express.json()); // Cấu hình middleware để server tự động đọc và phân tích dữ liệu dạng JSON từ request gửi lên
app.use(express.static(path.join(__dirname, 'public'))); // Cấu hình thư mục chứa các tệp tĩnh (HTML, CSS, JS frontend) nằm ở thư mục 'public'


// --- BỘ NHỚ TẠM VÀ CHỐNG SPAM (GIẢM TẢI DATABASE) ---
let searchCache = new Map(); // Lưu tạm kết quả tìm kiếm vào RAM để khi nhiều người tìm cùng 1 từ khóa sẽ trả về ngay mà không cần query lại DB
const requestTracker = new Map(); // Theo dõi số lượng request từ từng địa chỉ IP để chống spam
const requestWindowMs = 1000;
const requestTrackerCleanup = setInterval(() => {
    const now = performance.now();
    for (const [ip, { expiresAt }] of requestTracker) {
        if (expiresAt <= now) requestTracker.delete(ip);
    }
}, requestWindowMs).unref();
server.once('close', () => clearInterval(requestTrackerCleanup));

// Middleware chặn spam: Giới hạn nếu 1 IP gửi quá 15 request/giây sẽ tạm thời bị chặn để bảo vệ Database
app.use('/api/', (req, res, next) => {
    const clientAddress = req.ip;
    const ip = isIP(clientAddress || '') ? clientAddress : req.socket.remoteAddress;
    const now = performance.now();

    let counter = requestTracker.get(ip);
    if (!counter || counter.expiresAt <= now) {
        counter = { count: 0, expiresAt: now + requestWindowMs };
        requestTracker.set(ip, counter);
    }
    counter.count++;
    if (counter.count > 15) {
        return res.status(429).json({ error: "Bạn đang thao tác quá nhanh, vui lòng từ từ!" });
    }
    next();
});


// --- XỬ LÝ SỐ LƯỢNG NGƯỜI ONLINE THỰC TẾ ---
let activeUsers = 0; // Biến đếm số lượng người đang kết nối

io.on('connection', (socket) => {
    activeUsers++; // Khi có 1 trình duyệt mới mở trang web kết nối vào
    io.emit('update-online-count', activeUsers); // Phát số lượng online mới nhất tới toàn bộ client

    socket.on('disconnect', () => {
        activeUsers = Math.max(0, activeUsers - 1); // Khi có người tắt tab hoặc thoát web
        io.emit('update-online-count', activeUsers); // Cập nhật lại số online giảm đi
    });
});


// --- 1. CẤU HÌNH KẾT NỐI POSTGRESQL ---
function postgresConnectionOptions() {
    const url = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : undefined;
    const params = url?.searchParams;
    const ssl = { rejectUnauthorized: true };
    const hostname = params?.getAll('host').at(-1)
        || (url ? decodeURIComponent(url.hostname) : '') || process.env.PGHOST;
    // pg chỉ đặt SNI cho tên miền. Truyền cả địa chỉ IP đích để TLS xác minh đúng chứng chỉ.
    if (hostname) ssl.host = hostname.replace(/^\[|\]$/g, '');
    const configuredCA = process.env.DATABASE_CA?.replace(/\\r\\n|\\n/g, '\n').trim();

    // Tách tùy chọn TLS khỏi URL để pg không ghi đè cấu hình xác minh chứng chỉ.
    const tlsFiles = { sslrootcert: 'ca', sslcert: 'cert', sslkey: 'key' };
    for (const [parameter, field] of Object.entries(tlsFiles)) {
        const filename = params?.getAll(parameter).at(-1);
        if (filename && (field !== 'ca' || !configuredCA)) {
            ssl[field] = readFileSync(filename, 'utf8');
        }
        params?.delete(parameter);
    }
    if (configuredCA) ssl.ca = configuredCA;

    const sslnegotiation = params?.getAll('sslnegotiation').at(-1);
    for (const parameter of ['ssl', 'sslmode', 'sslnegotiation']) params?.delete(parameter);
    return { connectionString: url?.toString(), ssl, sslnegotiation };
}

const pool = new Pool({
    ...postgresConnectionOptions(),
    max: 30, // Tăng giới hạn số lượng kết nối đồng thời trong hàng đợi lên 30 để chịu tải tốt hơn
    idleTimeoutMillis: 30000, // Thời gian tự động đóng kết nối thừa nếu không dùng tới
    connectionTimeoutMillis: 2000, // Thời gian chờ tối đa khi kết nối vào database
});


// --- HÀM HỖ TRỢ XỬ LÝ CHUỖI VÀ TÌM KIẾM ---
const vietnameseLetters = 'áàảãạăắằẳẵặâấầẩẫậéèẻẽẹêếềểễệíìỉĩịóòỏõọôốồổỗộơớờởỡợúùủũụưứừửữựýỳỷỹỵđ';
const plainVietnameseLetters = 'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';
const unaccentSQL = column => `translate(LOWER(${column}), '${vietnameseLetters + vietnameseLetters.toUpperCase()}', '${plainVietnameseLetters.repeat(2)}')`;

// Hàm xử lý từ khóa tìm kiếm: tách các từ ra để tìm linh hoạt theo nhiều thứ tự từ khác nhau
function formatSearchPattern(text) {
    if (!text || !text.trim()) return '';
    const words = text.trim().normalize('NFC').split(/\s+/);
    return `%${words.join('%')}%`;
}

const trimmedOrdinal = String.raw`BTRIM(so_tt, E' \t\n\r\f\x0b')`;
// NUMERIC của PostgreSQL chấp nhận tối đa 131072 chữ số trước dấu thập phân.
const orderByOrdinal = `
    ORDER BY CASE
        WHEN ${trimmedOrdinal} ~ '^[+-]?[0-9]+$'
            AND LENGTH(LTRIM(${trimmedOrdinal}, '+-')) <= 131072
        THEN ${trimmedOrdinal}::numeric
    END ASC NULLS LAST, id_db ASC
`;

const searchPageSize = 20;

function parseSearchPage(value) {
    if (value === undefined) return null;
    if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) return NaN;
    const page = Number(value);
    return Number.isSafeInteger(page) && page > 0 ? page : NaN;
}

async function querySearch(sql, values, page) {
    const orderedSql = sql + orderByOrdinal;
    if (page === null) {
        const { rows } = await pool.query(orderedSql, values);
        return rows;
    }

    // Đếm và đọc trang trong một câu lệnh để cả hai dùng cùng một bản dữ liệu.
    const pageParameter = `$${values.length + 1}`;
    const { rows: [result] } = await pool.query(`
        WITH matches AS (
            SELECT COUNT(*)::integer AS total FROM (${sql}) AS filtered
        ), selected_page AS (
            SELECT total,
                LEAST(${pageParameter}::bigint, 1 + GREATEST(total - 1, 0) / ${searchPageSize})::int AS page
            FROM matches
        )
        SELECT total, page, COALESCE((
            SELECT json_agg(item)
            FROM (
                ${orderedSql}
                LIMIT ${searchPageSize}
                OFFSET (((SELECT page FROM selected_page) - 1) * ${searchPageSize})
            ) AS item
        ), '[]'::json) AS items
        FROM selected_page
    `, [...values, page]);
    return { ...result, pageSize: searchPageSize, totalPages: Math.ceil(result.total / searchPageSize) };
}

async function synchronize() {
    const counts = await syncData(pool);
    if (counts) {
        searchCache = new Map();
        console.log(`Đã đồng bộ ${counts.graves} hồ sơ mộ phần và ${counts.shrine} hồ sơ đền thờ`);
    }
    return counts;
}


// --- 3. API TRA CỨU: MỘ PHẦN (Có tích hợp Cache và tối ưu tìm kiếm) ---
app.get('/api/martyrs', async (req, res) => {
    const page = parseSearchPage(req.query.page);
    if (Number.isNaN(page)) return res.status(400).json({ error: 'Số trang phải là số nguyên dương hợp lệ' });

    try {
        const cache = searchCache;
        const cacheKey = JSON.stringify(req.query);
        if (cache.has(cacheKey)) {
            return res.json(cache.get(cacheKey)); // Nếu từ khóa này đã được tìm trước đó, lấy ngay kết quả từ RAM trả về
        }

        const { name, birth, home, area, row, grave } = req.query;
        let sql = `SELECT id_db AS id, so_tt, ho_va_ten, nam_sinh, que_quan, khu_lo, hang, so_mo FROM danh_sach_liet_si WHERE 1=1`;
        const values = []; 
        let paramIndex = 1;
        
        // Thêm các điều kiện tìm kiếm động nếu người dùng có nhập thông tin
        if (name && name.trim()) { sql += ` AND ${unaccentSQL('ho_va_ten')} LIKE ${unaccentSQL(`$${paramIndex}`)}`; values.push(formatSearchPattern(name)); paramIndex++; }
        if (birth && birth.trim()) { sql += ` AND nam_sinh ILIKE $${paramIndex}`; values.push(`%${birth.trim()}%`); paramIndex++; }
        if (home && home.trim()) { sql += ` AND ${unaccentSQL('que_quan')} LIKE ${unaccentSQL(`$${paramIndex}`)}`; values.push(formatSearchPattern(home)); paramIndex++; }
        if (area && area.trim()) { sql += ` AND ${unaccentSQL('khu_lo')} LIKE ${unaccentSQL(`$${paramIndex}`)}`; values.push(formatSearchPattern(area)); paramIndex++; }
        if (row && row.trim()) { sql += ` AND ${unaccentSQL('hang')} LIKE ${unaccentSQL(`$${paramIndex}`)}`; values.push(formatSearchPattern(row)); paramIndex++; }
        if (grave && grave.trim()) { sql += ` AND so_mo ILIKE $${paramIndex}`; values.push(`%${grave.trim()}%`); paramIndex++; }
        
        const result = await querySearch(sql, values, page);
        
        cache.set(cacheKey, result); // Lưu kết quả vào bộ nhớ tạm
        setTimeout(() => cache.delete(cacheKey), 30000); // Sau 30 giây tự động xóa cache này đi để cập nhật mới nếu cần

        res.json(result);
    } catch (err) { 
        console.error(err);
        res.status(500).json({ error: "Lỗi Server API Mộ phần" }); 
    }
});


// --- 4. API TRA CỨU: TRONG ĐỀN THỜ ---
app.get('/api/shrine-martyrs', async (req, res) => {
    const page = parseSearchPage(req.query.page);
    if (Number.isNaN(page)) return res.status(400).json({ error: 'Số trang phải là số nguyên dương hợp lệ' });

    try {
        const cache = searchCache;
        const cacheKey = 'shrine_' + JSON.stringify(req.query);
        if (cache.has(cacheKey)) {
            return res.json(cache.get(cacheKey));
        }

        const { name, birth, home, deathYear } = req.query;
        let sql = `
            SELECT id_db AS id, ho_va_ten AS name, nam_sinh AS birth, que_quan AS home, 
                   nam_hy_sinh AS "deathYear", board, "row", col 
            FROM danh_sach_trong_den WHERE 1=1
        `;
        const values = []; 
        let paramIndex = 1;
        
        if (name && name.trim()) { sql += ` AND ${unaccentSQL('ho_va_ten')} LIKE ${unaccentSQL(`$${paramIndex}`)}`; values.push(formatSearchPattern(name)); paramIndex++; }
        if (birth && birth.trim()) { sql += ` AND nam_sinh ILIKE $${paramIndex}`; values.push(`%${birth.trim()}%`); paramIndex++; }
        if (home && home.trim()) { sql += ` AND ${unaccentSQL('que_quan')} LIKE ${unaccentSQL(`$${paramIndex}`)}`; values.push(formatSearchPattern(home)); paramIndex++; }
        if (deathYear && deathYear.trim()) { sql += ` AND nam_hy_sinh ILIKE $${paramIndex}`; values.push(`%${deathYear.trim()}%`); paramIndex++; }
        
        const result = await querySearch(sql, values, page);
        
        cache.set(cacheKey, result);
        setTimeout(() => cache.delete(cacheKey), 30000);

        res.json(result);
    } catch (err) { 
        console.error(err);
        res.status(500).json({ error: "Lỗi Server API Đền Thờ" }); 
    }
});


// --- 5. API XEM CHI TIẾT 1 MỘ PHẦN ---
app.get('/api/martyrs/:id', async (req, res) => {
    try {
        const result = await pool.query(`SELECT * FROM danh_sach_liet_si WHERE id_db = $1`, [req.params.id]);
        if (result.rows.length === 0) return res.status(404).json({ message: "Không tìm thấy" });
        res.json(result.rows[0]);
    } catch (err) { res.status(500).json({ error: "Lỗi chi tiết mộ phần" }); }
});


// --- 6. API XEM CHI TIẾT 1 LIỆT SĨ TRONG ĐỀN THỜ ---
app.get('/api/shrine-martyrs/:id', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT id_db AS id, ho_va_ten AS name, nam_sinh AS birth, que_quan AS home, 
                   nam_hy_sinh AS "deathYear", don_vi AS unit, danh_hieu AS "title", 
                   board, "row", col, tieu_su AS bio 
            FROM danh_sach_trong_den WHERE id_db = $1
        `, [req.params.id]);
        if (result.rows.length === 0) return res.status(404).json({ message: "Không tìm thấy" });
        res.json(result.rows[0]);
    } catch (err) { res.status(500).json({ error: "Lỗi chi tiết đền thờ" }); }
});


// --- CÁC API ĐỒNG BỘ DỮ LIỆU THỦ CÔNG / WEBHOOK ---
async function handleSync(req, res) {
    res.set('Cache-Control', 'no-store');
    const token = process.env.SYNC_TOKEN;
    if (!token) return res.status(503).json({ error: 'Chưa cấu hình đồng bộ từ xa' });

    const match = /^Bearer (\S+)$/i.exec(req.get('Authorization') || '');
    const provided = Buffer.from(match?.[1] || '');
    const expected = Buffer.from(token);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
        return res.status(401).json({ error: 'Token đồng bộ không hợp lệ' });
    }

    try {
        const counts = await synchronize();
        if (!counts) return res.status(409).json({ error: 'Một lượt đồng bộ đang chạy' });
        res.json({ message: 'Đồng bộ thành công!', counts });
    } catch (error) {
        console.error('Lỗi đồng bộ:', error.message);
        res.status(500).json({ error: 'Không thể đồng bộ dữ liệu từ Google Sheets' });
    }
}

app.get('/api/sync-data', handleSync);
app.post('/api/sync-webhook', handleSync);


// --- KHỞI ĐỘNG SERVER ---
async function start() {
    await initializeDatabase(pool);
    server.listen(port, async () => {
        console.log(`Server đang lắng nghe tại cổng ${port}`);
        try {
            await synchronize();
        } catch (error) {
            console.error('Lỗi đồng bộ khi khởi động:', error.message);
        }
    });
}

start().catch(async error => {
    console.error('Không thể khởi tạo cơ sở dữ liệu:', error.message);
    process.exitCode = 1;
    await pool.end();
});
