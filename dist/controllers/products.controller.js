"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.deleteProduct = exports.updateProduct = exports.createProduct = exports.getProductById = exports.getProducts = void 0;
exports.syncProductPricingOnStartup = syncProductPricingOnStartup;
const db_1 = require("../config/db");
const uploadImage_1 = require("../middleware/uploadImage");
const redis_1 = require("../config/redis");
const COLUMN_MAP = {
    name: 'name',
    description: 'description',
    price: 'price',
    originalPrice: 'original_price',
    original_price: 'original_price',
    priceLabel: 'price_label',
    price_label: 'price_label',
    originalPriceLabel: 'original_price_label',
    original_price_label: 'original_price_label',
    image: 'image',
    images: 'images',
    cloudinary_public_id: 'cloudinary_public_id',
    category: 'category',
    rating: 'rating',
    reviews: 'reviews',
    badge: 'badge',
    inStock: 'in_stock',
    in_stock: 'in_stock',
    isLimited: 'is_limited',
    is_limited: 'is_limited',
    manualOutOfStock: 'manual_out_of_stock',
    manual_out_of_stock: 'manual_out_of_stock',
    features: 'features',
    specifications: 'specifications',
    minQuantity: 'min_quantity',
    min_quantity: 'min_quantity',
    hasIndoorOutdoorVariants: 'has_indoor_outdoor_variants',
    has_indoor_outdoor_variants: 'has_indoor_outdoor_variants',
    indoorPrice: 'indoor_price',
    indoor_price: 'indoor_price',
    outdoorPrice: 'outdoor_price',
    outdoor_price: 'outdoor_price',
    freeDelivery: 'free_delivery',
    free_delivery: 'free_delivery',
};
function formatProduct(row) {
    if (!row)
        return row;
    const priceNum = Number(row.price) || 0;
    const rawOrigPrice = row.original_price != null ? Number(row.original_price) : undefined;
    const origPriceNum = rawOrigPrice != null && rawOrigPrice > priceNum ? rawOrigPrice : undefined;
    let features = row.features;
    if (typeof features === 'string') {
        try {
            features = JSON.parse(features);
        }
        catch { }
    }
    let specifications = row.specifications;
    if (typeof specifications === 'string') {
        try {
            specifications = JSON.parse(specifications);
        }
        catch { }
    }
    let images = row.images;
    if (typeof images === 'string') {
        try {
            images = JSON.parse(images);
        }
        catch { }
    }
    return {
        id: String(row.id),
        name: row.name,
        description: row.description || '',
        price: priceNum,
        originalPrice: origPriceNum,
        priceLabel: `₦${priceNum.toLocaleString()}`,
        originalPriceLabel: origPriceNum ? `₦${origPriceNum.toLocaleString()}` : undefined,
        image: row.image,
        images: images || [],
        category: row.category,
        rating: Number(row.rating || 5),
        reviews: Number(row.reviews || 0),
        badge: row.badge || undefined,
        inStock: row.in_stock ?? true,
        isLimited: Boolean(row.is_limited),
        manualOutOfStock: Boolean(row.manual_out_of_stock),
        minQuantity: row.min_quantity != null ? Number(row.min_quantity) : 1,
        hasIndoorOutdoorVariants: Boolean(row.has_indoor_outdoor_variants),
        indoorPrice: row.indoor_price != null ? Number(row.indoor_price) : undefined,
        outdoorPrice: row.outdoor_price != null ? Number(row.outdoor_price) : undefined,
        freeDelivery: Boolean(row.free_delivery),
        features: features || [],
        specifications: specifications || {},
        createdAt: row.created_at,
    };
}
const getProducts = async (req, res, next) => {
    try {
        const { category } = req.query;
        const catKey = typeof category === 'string' && category.trim() ? category.trim() : 'all';
        const cacheKey = `cache:products:${catKey}`;
        // Try Redis cache first (sub-5ms response)
        const cached = await (0, redis_1.getJsonCache)(cacheKey);
        if (cached) {
            res.setHeader('X-Cache', 'HIT');
            res.status(200).json({ success: true, data: cached });
            return;
        }
        let sql = 'SELECT * FROM products ORDER BY created_at DESC';
        const params = [];
        if (category && category !== 'all' && category !== 'All') {
            sql = 'SELECT * FROM products WHERE category = $1 ORDER BY created_at DESC';
            params.push(category);
        }
        const result = await db_1.pool.query(sql, params);
        const data = result.rows.map(formatProduct);
        // Save in Redis cache for subsequent visitors (1 hour TTL)
        (0, redis_1.setJsonCache)(cacheKey, data, 3600).catch(() => { });
        res.setHeader('X-Cache', 'MISS');
        res.status(200).json({ success: true, data });
    }
    catch (err) {
        console.error('Internal Error (getProducts):', err);
        next(err);
    }
};
exports.getProducts = getProducts;
const getProductById = async (req, res, next) => {
    try {
        const { id } = req.params;
        const result = await db_1.pool.query('SELECT * FROM products WHERE id = $1', [id]);
        if (!result.rows[0]) {
            res.status(404).json({ success: false, error: 'Product not found' });
            return;
        }
        res.status(200).json({ success: true, data: formatProduct(result.rows[0]) });
    }
    catch (err) {
        next(err);
    }
};
exports.getProductById = getProductById;
function normalizePricingColumns(mappedCols, fallbackPrice = 0, fallbackOriginalPrice = null) {
    if (mappedCols.price !== undefined) {
        mappedCols.price = Number(mappedCols.price);
        mappedCols.price_label = `₦${mappedCols.price.toLocaleString()}`;
    }
    const effectivePrice = mappedCols.price !== undefined ? mappedCols.price : fallbackPrice;
    const hasExplicitOriginal = Object.prototype.hasOwnProperty.call(mappedCols, 'original_price');
    const candidateOriginal = hasExplicitOriginal
        ? mappedCols.original_price != null && mappedCols.original_price !== ''
            ? Number(mappedCols.original_price)
            : null
        : fallbackOriginalPrice;
    if (hasExplicitOriginal || (mappedCols.price !== undefined && fallbackOriginalPrice != null)) {
        if (candidateOriginal != null && Number.isFinite(candidateOriginal) && candidateOriginal > effectivePrice) {
            mappedCols.original_price = candidateOriginal;
            mappedCols.original_price_label = `₦${candidateOriginal.toLocaleString()}`;
        }
        else {
            mappedCols.original_price = null;
            mappedCols.original_price_label = null;
        }
    }
}
async function syncProductPricingOnStartup() {
    try {
        const updatedSpray = await db_1.pool.query(`UPDATE products
       SET price = 3500,
           price_label = '₦3,500',
           original_price = NULL,
           original_price_label = NULL
       WHERE id = 'bk-spray-001' AND price = 3000`);
        const updatedCarton = await db_1.pool.query(`UPDATE products
       SET price = 120000,
           price_label = '₦120,000',
           original_price = NULL,
           original_price_label = NULL
       WHERE id = 'carton-bulk-001' AND price = 100000`);
        const clearedSamePrice = await db_1.pool.query(`UPDATE products
       SET original_price = NULL,
           original_price_label = NULL
       WHERE original_price IS NOT NULL AND original_price <= price`);
        if ((updatedSpray.rowCount ?? 0) > 0 ||
            (updatedCarton.rowCount ?? 0) > 0 ||
            (clearedSamePrice.rowCount ?? 0) > 0) {
            await (0, redis_1.invalidateProductCache)();
            console.log(`✓ [Startup] Synced product pricing (spray: ${updatedSpray.rowCount}, carton: ${updatedCarton.rowCount}, cleared invalid original_price: ${clearedSamePrice.rowCount})`);
        }
    }
    catch (err) {
        console.warn('[Startup] Product pricing sync skipped:', err.message);
    }
}
const createProduct = async (req, res, next) => {
    try {
        const productData = req.body;
        const mappedCols = {};
        for (const [key, val] of Object.entries(productData)) {
            const col = COLUMN_MAP[key];
            if (col) {
                mappedCols[col] = val;
            }
        }
        normalizePricingColumns(mappedCols);
        const keys = Object.keys(mappedCols);
        if (keys.length === 0) {
            res.status(400).json({ success: false, error: 'No valid product fields provided' });
            return;
        }
        const values = keys.map(k => mappedCols[k]);
        const cols = keys.join(', ');
        const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');
        const result = await db_1.pool.query(`INSERT INTO products (${cols}) VALUES (${placeholders}) RETURNING *`, values);
        await (0, redis_1.invalidateProductCache)();
        res.status(201).json({ success: true, data: formatProduct(result.rows[0]) });
    }
    catch (err) {
        next(err);
    }
};
exports.createProduct = createProduct;
const updateProduct = async (req, res, next) => {
    try {
        const { id } = req.params;
        const updates = req.body;
        const mappedCols = {};
        for (const [key, val] of Object.entries(updates)) {
            const col = COLUMN_MAP[key];
            if (col) {
                mappedCols[col] = val;
            }
        }
        // Check if product exists in database before normalizing pricing against existing row
        const existing = await db_1.pool.query('SELECT id, price, original_price FROM products WHERE id = $1', [id]);
        const existingRow = existing.rows[0];
        normalizePricingColumns(mappedCols, existingRow?.price != null ? Number(existingRow.price) : 0, existingRow?.original_price != null ? Number(existingRow.original_price) : null);
        const keys = Object.keys(mappedCols);
        if (keys.length === 0) {
            res.status(400).json({ success: false, error: 'No valid update fields provided' });
            return;
        }
        let row;
        if (!existingRow) {
            // Product was a default in-memory product: UPSERT into database!
            const insertCols = ['id', ...keys];
            const insertValues = [id, ...keys.map(k => mappedCols[k])];
            const cols = insertCols.join(', ');
            const placeholders = insertCols.map((_, i) => `$${i + 1}`).join(', ');
            const insertResult = await db_1.pool.query(`INSERT INTO products (${cols}) VALUES (${placeholders}) RETURNING *`, insertValues);
            row = insertResult.rows[0];
        }
        else {
            // Product exists: update it
            const values = keys.map(k => mappedCols[k]);
            const setClauses = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
            const updateResult = await db_1.pool.query(`UPDATE products SET ${setClauses} WHERE id = $${keys.length + 1} RETURNING *`, [...values, id]);
            row = updateResult.rows[0];
        }
        if (!row) {
            res.status(404).json({ success: false, error: 'Product not found' });
            return;
        }
        await (0, redis_1.invalidateProductCache)();
        res.status(200).json({ success: true, data: formatProduct(row) });
    }
    catch (err) {
        console.error('updateProduct error:', err);
        next(err);
    }
};
exports.updateProduct = updateProduct;
const deleteProduct = async (req, res, next) => {
    try {
        const { id } = req.params;
        const fetchResult = await db_1.pool.query('SELECT * FROM products WHERE id = $1', [id]);
        const product = fetchResult.rows[0];
        if (!product) {
            await (0, redis_1.invalidateProductCache)();
            res.status(200).json({ success: true, message: 'Product already deleted or not found' });
            return;
        }
        if (product.cloudinary_public_id) {
            await (0, uploadImage_1.deleteFromCloudinary)(product.cloudinary_public_id).catch(() => { });
        }
        await db_1.pool.query('DELETE FROM products WHERE id = $1', [id]);
        await (0, redis_1.invalidateProductCache)();
        res.status(200).json({ success: true, message: 'Product deleted successfully' });
    }
    catch (err) {
        next(err);
    }
};
exports.deleteProduct = deleteProduct;
//# sourceMappingURL=products.controller.js.map