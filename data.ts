/**
 * 课程插件的静态数据：资料类型、允许的后缀、文案
 *
 * 资料文件本身走 Hydro 的存储服务（本站已经接到 AList），这里只负责
 * 「按后缀判断类型 → 决定怎么展示」。
 */

export type MaterialKind = 'ppt' | 'pdf' | 'md' | 'video' | 'html' | 'image' | 'code' | 'other';

export const KIND_TEXT: Record<MaterialKind, string> = {
    ppt: '幻灯片',
    pdf: 'PDF',
    md: 'Markdown',
    video: '视频',
    html: '网页',
    image: '图片',
    code: '代码 / 压缩包',
    other: '其它',
};

export const KIND_ICON: Record<MaterialKind, string> = {
    ppt: '📊',
    pdf: '📕',
    md: '📝',
    video: '🎬',
    html: '🌐',
    image: '🖼️',
    code: '💾',
    other: '📎',
};

/** 后缀 → 类型。不在表里的一律 other */
const EXT_KIND: Record<string, MaterialKind> = {};
function reg(kind: MaterialKind, exts: string[]) {
    for (const e of exts) EXT_KIND[e] = kind;
}
reg('ppt', ['ppt', 'pptx', 'key', 'odp']);
reg('pdf', ['pdf']);
reg('md', ['md', 'markdown']);
reg('video', ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'avi']);
reg('html', ['html', 'htm']);
reg('image', ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico']);
reg('code', [
    'c', 'cc', 'cpp', 'cxx', 'h', 'hpp', 'py', 'java', 'js', 'ts', 'go', 'rs', 'rb', 'php', 'cs',
    'sh', 'bat', 'sql', 'json', 'yaml', 'yml', 'xml', 'csv', 'txt', 'in', 'out', 'ans',
    'zip', 'rar', '7z', 'tar', 'gz',
]);

export function extOf(filename: string) {
    const m = String(filename || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    return m ? m[1] : '';
}

export function kindOf(filename: string): MaterialKind {
    return EXT_KIND[extOf(filename)] || 'other';
}

/**
 * 后缀 → MIME。
 * 存储层的元数据不一定带 Content-Type（本站接的是 AList），拿不到就靠这里推断，
 * 否则 PDF / 视频会被浏览器当成二进制文件下载而不是直接打开。
 */
const EXT_MIME: Record<string, string> = {
    md: 'text/markdown; charset=utf-8', markdown: 'text/markdown; charset=utf-8',
    txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8',
    json: 'application/json', xml: 'application/xml', yaml: 'text/yaml', yml: 'text/yaml',
    html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
    pdf: 'application/pdf',
    ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/x-m4v', mkv: 'video/x-matroska',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon',
    zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed',
    tar: 'application/x-tar', gz: 'application/gzip',
    c: 'text/plain; charset=utf-8', cpp: 'text/plain; charset=utf-8', py: 'text/plain; charset=utf-8',
    js: 'text/plain; charset=utf-8', ts: 'text/plain; charset=utf-8', java: 'text/plain; charset=utf-8',
};

/** 按文件名/后缀猜 MIME；猜不出返回空串 */
export function mimeOf(nameOrExt: string) {
    const s = String(nameOrExt || '').toLowerCase();
    const ext = s.includes('.') ? extOf(s) : s;
    return EXT_MIME[ext] || '';
}

/** 能在页面里「直接看」的类型（其余给下载） */
export function isViewable(kind: MaterialKind) {
    return kind === 'md' || kind === 'pdf' || kind === 'video' || kind === 'html' || kind === 'image';
}

export const KIND_ORDER: MaterialKind[] = ['md', 'ppt', 'pdf', 'video', 'html', 'image', 'code', 'other'];

/** 练习与作业 */
export type WorkKind = 'practice' | 'homework';
export const WORK_TEXT: Record<WorkKind, string> = {
    practice: '课堂同步练习',
    homework: '课后作业',
};

/** 课程封面等文本长度 */
export const TITLE_MAX = 60;
export const BRIEF_MAX = 300;
