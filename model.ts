import { db, ObjectId, ProblemModel, STATUS, SystemModel, UserModel } from 'hydrooj';
import { kindOf, MaterialKind, WorkKind } from './data';

/**
 * 课程插件的数据层。
 *
 * 目录结构（两棵树）
 *   分类：一级 → 二级（用于课程首页分组与后台树形管理）
 *   内容：课程 → 章 → 节（资料 / 练习 / 作业 挂在「节」上）
 *
 * 集合
 *   course.category  分类
 *   course.course    课程
 *   course.chapter   章
 *   course.lesson    节
 *   course.material  资料（文件本体在 storage 里，这里只存索引）
 *   course.work      练习 / 作业（只存题目 ID，完成度用 AC 记录判断）
 *   course.note      课堂笔记（每人在每节一份）
 *   course.enroll    选课（购买或管理员赠送）
 *   course.progress  进度（手动标记完成 / 自动完成）
 */

export const CATEGORY_COLL = 'course.category';
export const COURSE_COLL = 'course.course';
export const CHAPTER_COLL = 'course.chapter';
export const LESSON_COLL = 'course.lesson';
export const MATERIAL_COLL = 'course.material';
export const WORK_COLL = 'course.work';
export const NOTE_COLL = 'course.note';
export const ENROLL_COLL = 'course.enroll';
export const PROGRESS_COLL = 'course.progress';

const collCategory = db.collection(CATEGORY_COLL);
const collCourse = db.collection(COURSE_COLL);
const collChapter = db.collection(CHAPTER_COLL);
const collLesson = db.collection(LESSON_COLL);
const collMaterial = db.collection(MATERIAL_COLL);
const collWork = db.collection(WORK_COLL);
const collNote = db.collection(NOTE_COLL);
const collEnroll = db.collection(ENROLL_COLL);
const collProgress = db.collection(PROGRESS_COLL);

// ---------------------------------------------------------------- 系统设置

function cfgRaw(key: string) {
    try {
        return SystemModel.get(`course.${key}`);
    } catch (e) {
        return undefined;
    }
}

export function cfgStr(key: string, def: string) {
    const v = cfgRaw(key);
    return v === undefined || v === null || v === '' ? def : String(v);
}

export function cfgNum(key: string, def: number) {
    const v = cfgRaw(key);
    return v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? def : Number(v);
}

export function cfgBool(key: string, def: boolean) {
    const v = cfgRaw(key);
    if (v === undefined || v === null || v === '') return def;
    if (typeof v === 'boolean') return v;
    const s = String(v).trim().toLowerCase();
    if (['false', 'off', '0', 'no', 'none'].includes(s)) return false;
    if (['true', 'on', '1', 'yes'].includes(s)) return true;
    return def;
}

/** 课程实际售价 = 课程定价 × 全局倍率 */
export function priceOf(course: any) {
    const base = Number(course?.price) || 0;
    if (base <= 0) return 0;
    return Math.max(1, Math.round(base * cfgNum('priceFactor', 1)));
}

export async function coinNow(uid: number) {
    const doc: any = await UserModel.coll.findOne({ _id: uid }, { projection: { coin_now: 1 } });
    return (doc && Number(doc.coin_now)) || 0;
}

export function coinModel(): any {
    const m = (global as any).Hydro?.model?.coin;
    if (!m || typeof m.decr !== 'function') {
        throw new Error('硬币插件（coin）未安装或未加载，课程无法收费');
    }
    return m;
}

// ------------------------------------------------------------------ 分类

export interface CategoryDoc {
    _id: ObjectId;
    parentId: ObjectId | null;
    name: string;
    order: number;
    hidden: boolean;
    createdAt: Date;
}

class CategoryModel {
    static coll = collCategory;

    static async listAll() {
        return collCategory.find({}).sort({ parentId: 1, order: 1, name: 1 }).toArray();
    }

    /** 返回 [{...一级, children:[...二级]}] */
    static async tree(includeHidden = true) {
        const all = await CategoryModel.listAll();
        const roots = all.filter((c) => !c.parentId);
        return roots
            .filter((c) => includeHidden || !c.hidden)
            .map((r) => ({
                ...r,
                children: all
                    .filter((c) => c.parentId && String(c.parentId) === String(r._id))
                    .filter((c) => includeHidden || !c.hidden),
            }));
    }

    /** 某个分类及其所有子分类的 id（用于筛选课程） */
    static async selfAndChildren(id: ObjectId) {
        const kids = await collCategory.find({ parentId: id }).toArray();
        return [id, ...kids.map((k) => k._id)];
    }

    static async add(name: string, parentId: ObjectId | null, order = 0) {
        const res = await collCategory.insertOne({
            parentId: parentId || null, name, order, hidden: false, createdAt: new Date(),
        } as any);
        return res.insertedId;
    }

    static async update(id: ObjectId, patch: Partial<CategoryDoc>) {
        await collCategory.updateOne({ _id: id }, { $set: patch });
    }

    /** 删分类：先把子分类与课程的归属清掉，避免留下悬空引用 */
    static async remove(id: ObjectId) {
        const kids = await collCategory.find({ parentId: id }).toArray();
        const ids = [id, ...kids.map((k) => k._id)];
        await collCourse.updateMany({ categoryId: { $in: ids } }, { $set: { categoryId: null } });
        await collCategory.deleteMany({ _id: { $in: ids } });
    }
}

// ------------------------------------------------------------------ 课程

class CourseModel {
    static coll = collCourse;

    static async add(doc: any) {
        const res = await collCourse.insertOne({
            categoryId: doc.categoryId || null,
            title: doc.title,
            brief: doc.brief || '',
            cover: doc.cover || '',
            owner: doc.owner,
            teachers: doc.teachers || [],
            price: Math.max(0, Number(doc.price) || 0),
            isPublic: doc.isPublic !== false,
            status: doc.status || 'open',
            order: Number(doc.order) || 0,
            createdAt: new Date(),
            updateAt: new Date(),
        } as any);
        return res.insertedId;
    }

    static async get(id: ObjectId | string) {
        try {
            return collCourse.findOne({ _id: new ObjectId(String(id)) });
        } catch (e) {
            return null;
        }
    }

    static async update(id: ObjectId, patch: any) {
        await collCourse.updateOne({ _id: id }, { $set: { ...patch, updateAt: new Date() } });
    }

    /** 删课：章/节/资料/练习/笔记/选课/进度一起清掉（资料文件保留在存储里，不主动删，避免误删） */
    static async remove(id: ObjectId) {
        const lessons = await collLesson.find({ courseId: id }).toArray();
        const lessonIds = lessons.map((l) => l._id);
        await Promise.all([
            collChapter.deleteMany({ courseId: id }),
            collLesson.deleteMany({ courseId: id }),
            collMaterial.deleteMany({ courseId: id }),
            collWork.deleteMany({ courseId: id }),
            collNote.deleteMany({ courseId: id }),
            collEnroll.deleteMany({ courseId: id }),
            collProgress.deleteMany({ courseId: id }),
        ]);
        await collCourse.deleteOne({ _id: id });
        return lessonIds.length;
    }

    /** 课程列表（可按分类与关键字筛选） */
    static async list(opt: { categoryIds?: ObjectId[], keyword?: string, includeClosed?: boolean } = {}) {
        const q: any = {};
        if (opt.categoryIds && opt.categoryIds.length) q.categoryId = { $in: opt.categoryIds };
        if (!opt.includeClosed) q.status = { $ne: 'closed' };
        if (opt.keyword) {
            const kw = String(opt.keyword).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            q.$or = [{ title: { $regex: kw, $options: 'i' } }, { brief: { $regex: kw, $options: 'i' } }];
        }
        return collCourse.find(q).sort({ order: 1, createdAt: -1 }).toArray();
    }

    static async stats(courseIds: ObjectId[]) {
        if (!courseIds.length) return {};
        const [lessons, chapters, members] = await Promise.all([
            collLesson.aggregate([{ $match: { courseId: { $in: courseIds } } }, { $group: { _id: '$courseId', n: { $sum: 1 } } }]).toArray(),
            collChapter.aggregate([{ $match: { courseId: { $in: courseIds } } }, { $group: { _id: '$courseId', n: { $sum: 1 } } }]).toArray(),
            collEnroll.aggregate([{ $match: { courseId: { $in: courseIds } } }, { $group: { _id: '$courseId', n: { $sum: 1 } } }]).toArray(),
        ]);
        const m: Record<string, any> = {};
        for (const id of courseIds) m[String(id)] = { lessons: 0, chapters: 0, members: 0 };
        for (const x of lessons) m[String(x._id)].lessons = x.n;
        for (const x of chapters) m[String(x._id)].chapters = x.n;
        for (const x of members) m[String(x._id)].members = x.n;
        return m;
    }

    /** 从题目 ID 批量取标题（拿不到就退回 PID） */
    static async problemTitles(domainId: string, pids: number[]) {
        const dict: Record<number, string> = {};
        if (!pids.length) return dict;
        const pdict: any = await ProblemModel.getList(domainId, Array.from(new Set(pids)), true, false).catch(() => ({}));
        for (const pid of pids) {
            const p = pdict[pid] || pdict[String(pid)];
            dict[pid] = p ? p.title : `P${pid}`;
        }
        return dict;
    }
}

// ----------------------------------------------------------- 章 / 节 / 资料

class ChapterModel {
    static coll = collChapter;

    static async list(courseId: ObjectId) {
        return collChapter.find({ courseId }).sort({ order: 1, _id: 1 }).toArray();
    }

    static async add(courseId: ObjectId, title: string, order = 0) {
        const res = await collChapter.insertOne({ courseId, title, order } as any);
        return res.insertedId;
    }

    static async update(id: ObjectId, patch: any) {
        await collChapter.updateOne({ _id: id }, { $set: patch });
    }

    static async remove(id: ObjectId, courseId: ObjectId) {
        const lessons = await collLesson.find({ chapterId: id, courseId }).toArray();
        for (const l of lessons) await LessonModel.remove(l._id, courseId);
        await collChapter.deleteOne({ _id: id });
    }
}

class LessonModel {
    static coll = collLesson;

    static async list(courseId: ObjectId) {
        return collLesson.find({ courseId }).sort({ order: 1, _id: 1 }).toArray();
    }

    static async get(id: ObjectId | string) {
        try {
            return collLesson.findOne({ _id: new ObjectId(String(id)) });
        } catch (e) {
            return null;
        }
    }

    static async add(courseId: ObjectId, chapterId: ObjectId, title: string, order = 0) {
        const res = await collLesson.insertOne({ courseId, chapterId, title, order } as any);
        return res.insertedId;
    }

    static async update(id: ObjectId, patch: any) {
        await collLesson.updateOne({ _id: id }, { $set: patch });
    }

    static async remove(id: ObjectId, courseId: ObjectId) {
        await Promise.all([
            collLesson.deleteOne({ _id: id }),
            collMaterial.deleteMany({ lessonId: id, courseId }),
            collWork.deleteMany({ lessonId: id, courseId }),
            collNote.deleteMany({ lessonId: id, courseId }),
            collProgress.deleteMany({ lessonId: id, courseId }),
        ]);
    }

    /** 课程里所有节的顺序编号（给「第 N 节」显示用） */
    static indexMap(lessons: any[]) {
        const m: Record<string, number> = {};
        lessons.forEach((l, i) => { m[String(l._id)] = i + 1; });
        return m;
    }
}

class MaterialModel {
    static coll = collMaterial;

    static async listByCourse(courseId: ObjectId) {
        return collMaterial.find({ courseId }).sort({ order: 1, _id: 1 }).toArray();
    }

    static async listByLesson(courseId: ObjectId, lessonId: ObjectId) {
        return collMaterial.find({ courseId, lessonId }).sort({ order: 1, _id: 1 }).toArray();
    }

    static async get(id: ObjectId | string) {
        try {
            return collMaterial.findOne({ _id: new ObjectId(String(id)) });
        } catch (e) {
            return null;
        }
    }

    static async add(doc: { courseId: ObjectId, lessonId: ObjectId, title: string, storagePath?: string, ext?: string, size?: number, mime?: string, kind?: MaterialKind, order?: number }) {
        const kind = doc.kind || kindOf(doc.ext || doc.storagePath || doc.title);
        const res = await collMaterial.insertOne({
            courseId: doc.courseId,
            lessonId: doc.lessonId,
            title: doc.title,
            storagePath: doc.storagePath || '',
            ext: doc.ext || '',
            size: doc.size || 0,
            mime: doc.mime || '',
            kind,
            order: doc.order || 0,
            createdAt: new Date(),
        } as any);
        return res.insertedId;
    }

    static async remove(id: ObjectId) {
        await collMaterial.deleteOne({ _id: id });
    }

    static async countByLesson(courseId: ObjectId) {
        const rows = await collMaterial.aggregate([
            { $match: { courseId } },
            { $group: { _id: '$lessonId', n: { $sum: 1 } } },
        ]).toArray();
        const m: Record<string, number> = {};
        for (const r of rows) m[String(r._id)] = r.n;
        return m;
    }
}

// --------------------------------------------------------------- 练习 / 作业

class WorkModel {
    static coll = collWork;

    static async listByCourse(courseId: ObjectId) {
        return collWork.find({ courseId }).sort({ kind: 1, order: 1, _id: 1 }).toArray();
    }

    static async listByLesson(courseId: ObjectId, lessonId: ObjectId) {
        return collWork.find({ courseId, lessonId }).sort({ order: 1, _id: 1 }).toArray();
    }

    static async get(id: ObjectId | string) {
        try {
            return collWork.findOne({ _id: new ObjectId(String(id)) });
        } catch (e) {
            return null;
        }
    }

    static async add(doc: { courseId: ObjectId, lessonId: ObjectId, kind: WorkKind, title: string, desc?: string, pids?: number[], dueAt?: Date | null, order?: number }) {
        const res = await collWork.insertOne({
            courseId: doc.courseId,
            lessonId: doc.lessonId,
            kind: doc.kind,
            title: doc.title,
            desc: doc.desc || '',
            pids: Array.from(new Set(doc.pids || [])),
            dueAt: doc.dueAt || null,
            order: doc.order || 0,
            createdAt: new Date(),
        } as any);
        return res.insertedId;
    }

    static async update(id: ObjectId, patch: any) {
        if (patch.pids) patch.pids = Array.from(new Set(patch.pids));
        await collWork.updateOne({ _id: id }, { $set: patch });
    }

    static async remove(id: ObjectId) {
        await collWork.deleteOne({ _id: id });
    }
}

// ------------------------------------------------------------------ 笔记

class NoteModel {
    static coll = collNote;

    static async get(courseId: ObjectId, lessonId: ObjectId, uid: number) {
        return collNote.findOne({ courseId, lessonId, uid });
    }

    static async listByLesson(courseId: ObjectId, lessonId: ObjectId) {
        return collNote.find({ courseId, lessonId }).sort({ updateAt: -1 }).toArray();
    }

    static async save(courseId: ObjectId, lessonId: ObjectId, uid: number, content: string) {
        await collNote.updateOne(
            { courseId, lessonId, uid },
            { $set: { content, updateAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
            { upsert: true },
        );
    }
}

// ------------------------------------------------------------ 选课 / 进度

class EnrollModel {
    static coll = collEnroll;

    static async get(courseId: ObjectId, uid: number) {
        return collEnroll.findOne({ courseId, uid });
    }

    static async has(courseId: ObjectId, uid: number) {
        return !!(await EnrollModel.get(courseId, uid));
    }

    static async add(courseId: ObjectId, uid: number, source: 'buy' | 'gift', price = 0) {
        const res = await collEnroll.updateOne(
            { courseId, uid },
            { $setOnInsert: { courseId, uid, source, price, at: new Date() } },
            { upsert: true },
        );
        return res.upsertedCount > 0;
    }

    static async remove(courseId: ObjectId, uid: number) {
        const r = await collEnroll.deleteOne({ courseId, uid });
        await collProgress.deleteMany({ courseId, uid });
        return r.deletedCount > 0;
    }

    static async listByCourse(courseId: ObjectId) {
        return collEnroll.find({ courseId }).sort({ at: 1 }).toArray();
    }

    static async listByUser(uid: number) {
        return collEnroll.find({ uid }).sort({ at: -1 }).toArray();
    }

    static async removeByCourse(courseId: ObjectId) {
        await collEnroll.deleteMany({ courseId });
    }
}

class ProgressModel {
    static coll = collProgress;

    static async listByUser(courseId: ObjectId, uid: number) {
        return collProgress.find({ courseId, uid }).toArray();
    }

    static async mark(courseId: ObjectId, lessonId: ObjectId, uid: number, by: number) {
        await collProgress.updateOne(
            { courseId, lessonId, uid },
            { $set: { doneAt: new Date(), by } },
            { upsert: true },
        );
    }

    static async unmark(courseId: ObjectId, lessonId: ObjectId, uid: number) {
        await collProgress.deleteOne({ courseId, lessonId, uid });
    }
}

// ------------------------------------------------------------ 组合查询

/**
 * 计算一个学生在某课程里每节课的完成情况。
 * 规则：该节有练习/作业 → 题目全部 AC 才算完成；没有题目 → 看有没有手动标记完成。
 */
export async function lessonStatus(courseId: ObjectId, lessons: any[], works: any[], uid: number, domainId: string) {
    const pids: number[] = [];
    for (const w of works) for (const p of w.pids || []) pids.push(p);
    let psdict: any = {};
    if (uid && pids.length) {
        psdict = await ProblemModel.getListStatus(domainId, uid, pids).catch(() => ({}));
    }
    const manual = uid
        ? new Set((await ProgressModel.listByUser(courseId, uid)).map((p) => String(p.lessonId)))
        : new Set<string>();

    const map: Record<string, { done: boolean, total: number, solved: number, hasWork: boolean, manual: boolean }> = {};
    for (const l of lessons) {
        const lid = String(l._id);
        const myWorks = works.filter((w) => String(w.lessonId) === lid);
        const myPids: number[] = [];
        for (const w of myWorks) for (const p of w.pids || []) myPids.push(p);
        const uniq = Array.from(new Set(myPids));
        let solved = 0;
        for (const pid of uniq) {
            const s = psdict[pid] || psdict[String(pid)];
            if (s && s.status === STATUS.STATUS_ACCEPTED) solved += 1;
        }
        const hasWork = uniq.length > 0;
        const manualDone = manual.has(lid);
        map[lid] = {
            done: hasWork ? solved === uniq.length : manualDone,
            total: uniq.length,
            solved,
            hasWork,
            manual: manualDone,
        };
    }
    return map;
}

/** 课程整体进度（0~100） */
export function courseProgress(lessons: any[], statusMap: Record<string, { done: boolean }>) {
    if (!lessons.length) return 0;
    let done = 0;
    for (const l of lessons) if (statusMap[String(l._id)]?.done) done += 1;
    return Math.round((done / lessons.length) * 100);
}

export {
    CategoryModel, CourseModel, ChapterModel, LessonModel,
    MaterialModel, WorkModel, NoteModel, EnrollModel, ProgressModel,
};
