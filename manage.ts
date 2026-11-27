import {
    Context, Handler, NotFoundError, ObjectId, PRIV, StorageModel, Types, UserModel,
    ValidationError, param,
} from 'hydrooj';
import { kindOf, extOf, mimeOf, WORK_TEXT, WorkKind } from './data';
import {
    CategoryModel, ChapterModel, CourseModel, EnrollModel, LessonModel, MaterialModel,
    WorkModel, cfgNum, cfgStr, courseProgress, lessonStatus,
} from './model';

/**
 * 课程插件 —— 后台管理（/manage/course）
 *
 * 权限：
 *   - 分类管理、建课/删课：仅管理员（PRIV_EDIT_SYSTEM / PRIV_ALL）
 *   - 某门课的章/节/资料/题目/成员：管理员，或（course.managePerm = teacher 时）这门课的教师
 */

/** 解析题目 ID：支持逗号、空格、换行、顿号分隔 */
function parsePids(raw: any): number[] {
    return Array.from(new Set(
        String(raw || '')
            .split(/[\s,，、;；]+/)
            .map((x) => parseInt(x, 10))
            .filter((x) => Number.isSafeInteger(x) && x > 0),
    ));
}

function checkTitle(raw: any, field = 'title', max = 60) {
    const s = String(raw || '').trim();
    if (!s) throw new ValidationError(field, null, '标题不能为空');
    return s.slice(0, max);
}

/** Date → <input type="datetime-local"> 需要的本地时间格式；读回来时 new Date('YYYY-MM-DDTHH:mm') 也按本地时间解析，两边一致 */
function dtLocal(d: any) {
    if (!d) return '';
    const t = new Date(d);
    if (Number.isNaN(t.getTime())) return '';
    const p = (n: number) => String(n).padStart(2, '0');
    return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}T${p(t.getHours())}:${p(t.getMinutes())}`;
}

async function ensureAdmin(h: Handler) {
    if (!h.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM) && !h.user.hasPriv(PRIV.PRIV_ALL)) {
        throw new ValidationError('cid', null, '只有管理员能管理课程目录');
    }
}

async function ensureManage(h: Handler, course: any) {
    if (h.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM) || h.user.hasPriv(PRIV.PRIV_ALL)) return;
    const mode = cfgStr('managePerm', 'edit_system');
    const uid = h.user._id;
    if (mode === 'teacher' && course
        && (String(course.owner) === String(uid) || (course.teachers || []).map(String).includes(String(uid)))) {
        return;
    }
    throw new ValidationError('cid', null, '你没有管理这门课的权限');
}

/** 同一批里上移/下移：直接把 order 与相邻那条交换 */
async function swapOrder(coll: any, parent: any, id: ObjectId, dir: 1 | -1) {
    const rows = await coll.find(parent).sort({ order: 1, _id: 1 }).toArray();
    const idx = rows.findIndex((r: any) => String(r._id) === String(id));
    const j = idx + dir;
    if (idx < 0 || j < 0 || j >= rows.length) return;
    const a = rows[idx];
    const b = rows[j];
    const ao = Number(a.order) || 0;
    const bo = Number(b.order) || 0;
    await coll.updateOne({ _id: a._id }, { $set: { order: bo === ao ? ao + dir : bo } });
    await coll.updateOne({ _id: b._id }, { $set: { order: ao === bo ? bo - dir : ao } });
}

// ---------------------------------------------------------------- 仪表盘

class CourseManageHandler extends Handler {
    async get() {
        await ensureAdmin(this);
        const [tree, courses] = await Promise.all([
            CategoryModel.tree(true),
            CourseModel.list({ includeClosed: true }),
        ]);
        const stats = await CourseModel.stats(courses.map((c) => c._id));
        const owners = Array.from(new Set(courses.map((c) => c.owner)));
        const unameMap: Record<string, string> = {};
        if (owners.length) {
            const udict: any = await UserModel.getList('system', owners).catch(() => ({}));
            for (const uid of owners) unameMap[String(uid)] = udict[uid]?.uname || `UID ${uid}`;
        }
        this.response.template = 'course_manage.html';
        this.response.body = {
            tree,
            courses: courses.map((c) => ({
                ...c,
                ...(stats[String(c._id)] || { chapters: 0, lessons: 0, members: 0 }),
                ownerName: unameMap[String(c.owner)] || `UID ${c.owner}`,
            })),
            flatCategories: await CategoryModel.listAll(),
        };
    }
}

// ---------------------------------------------------------------- 分类管理

class CourseCategoryHandler extends Handler {
    async get() {
        await ensureAdmin(this);
        this.response.template = 'course_category.html';
        this.response.body = { tree: await CategoryModel.tree(true) };
    }

    @param('op', Types.String)
    @param('id', Types.ObjectId, true)
    @param('name', Types.String, true)
    @param('parentId', Types.ObjectId, true)
    @param('order', Types.String, true)
    @param('hidden', Types.String, true)
    @param('dir', Types.String, true)
    async post(domainId: string, op: string, id: ObjectId, name: string, parentId: ObjectId, order: string, hidden: string, dir: string) {
        await ensureAdmin(this);
        if (op === 'add') {
            await CategoryModel.add(checkTitle(name, 'name', 30), parentId || null, Number(order) || 0);
        } else if (op === 'update' && id) {
            await CategoryModel.update(id, {
                name: checkTitle(name, 'name', 30),
                order: Number(order) || 0,
                hidden: hidden === 'on',
            } as any);
        } else if (op === 'delete' && id) {
            await CategoryModel.remove(id);
        } else if (op === 'move' && id) {
            const cat: any = await CategoryModel.coll.findOne({ _id: id });
            if (cat) await swapOrder(CategoryModel.coll, { parentId: cat.parentId || null }, id, dir === 'up' ? -1 : 1);
        }
        this.response.redirect = this.url('course_category');
    }
}

// ---------------------------------------------------------------- 课程增改

class CourseNewHandler extends Handler {
    async get() {
        await ensureAdmin(this);
        this.response.template = 'course_edit.html';
        this.response.body = { course: null, flatCategories: await CategoryModel.listAll() };
    }

    @param('title', Types.String)
    @param('brief', Types.String, true)
    @param('cover', Types.String, true)
    @param('price', Types.String, true)
    @param('categoryId', Types.String, true)
    @param('teachers', Types.String, true)
    @param('isPublic', Types.String, true)
    async post(domainId: string, title: string, brief: string, cover: string, price: string, categoryId: string, teachers: string, isPublic: string) {
        await ensureAdmin(this);
        const ids = parsePids(teachers).filter((x) => x > 0);
        const cid = await CourseModel.add({
            title: checkTitle(title),
            brief: String(brief || '').slice(0, 300),
            cover: String(cover || '').trim(),
            owner: this.user._id,
            teachers: ids,
            price: Math.max(0, Number(price) || 0),
            categoryId: categoryId && ObjectId.isValid(categoryId) ? new ObjectId(categoryId) : null,
            isPublic: isPublic !== 'off',
        });
        this.response.redirect = this.url('course_chapter_admin', { cid });
    }
}

class CourseEditHandler extends Handler {
    @param('cid', Types.ObjectId)
    async get(domainId: string, cid: ObjectId) {
        const course = await CourseModel.get(cid);
        if (!course) throw new NotFoundError('课程不存在');
        await ensureManage(this, course);
        this.response.template = 'course_edit.html';
        this.response.body = { course, flatCategories: await CategoryModel.listAll() };
    }

    @param('cid', Types.ObjectId)
    @param('op', Types.String, true)
    @param('title', Types.String, true)
    @param('brief', Types.String, true)
    @param('cover', Types.String, true)
    @param('price', Types.String, true)
    @param('categoryId', Types.String, true)
    @param('teachers', Types.String, true)
    @param('status', Types.String, true)
    async post(domainId: string, cid: ObjectId, op: string, title: string, brief: string, cover: string, price: string, categoryId: string, teachers: string, status: string) {
        const course = await CourseModel.get(cid);
        if (!course) throw new NotFoundError('课程不存在');
        await ensureManage(this, course);
        if (op === 'delete') {
            await ensureAdmin(this);
            await CourseModel.remove(cid);
            this.response.redirect = this.url('course_manage');
            return;
        }
        await CourseModel.update(cid, {
            title: checkTitle(title),
            brief: String(brief || '').slice(0, 300),
            cover: String(cover || '').trim(),
            price: Math.max(0, Number(price) || 0),
            categoryId: categoryId && ObjectId.isValid(categoryId) ? new ObjectId(categoryId) : null,
            teachers: parsePids(teachers),
            status: status === 'closed' ? 'closed' : 'open',
        });
        this.response.redirect = this.url('course_chapter_admin', { cid });
    }
}

// ------------------------------------------------------------ 章 / 节管理

class CourseChapterAdminHandler extends Handler {
    @param('cid', Types.ObjectId)
    async get(domainId: string, cid: ObjectId) {
        const course = await CourseModel.get(cid);
        if (!course) throw new NotFoundError('课程不存在');
        await ensureManage(this, course);
        const [chapters, lessons] = await Promise.all([
            ChapterModel.list(cid), LessonModel.list(cid),
        ]);
        this.response.template = 'course_chapter.html';
        this.response.body = {
            course,
            chapters: chapters.map((ch) => ({
                ...ch,
                lessons: lessons.filter((l) => String(l.chapterId) === String(ch._id)),
            })),
            orphan: lessons.filter((l) => !chapters.some((ch) => String(ch._id) === String(l.chapterId))),
        };
    }

    @param('cid', Types.ObjectId)
    @param('op', Types.String)
    @param('id', Types.ObjectId, true)
    @param('chapterId', Types.ObjectId, true)
    @param('title', Types.String, true)
    @param('dir', Types.String, true)
    async post(domainId: string, cid: ObjectId, op: string, id: ObjectId, chapterId: ObjectId, title: string, dir: string) {
        const course = await CourseModel.get(cid);
        if (!course) throw new NotFoundError('课程不存在');
        await ensureManage(this, course);

        if (op === 'addChapter') {
            const n = (await ChapterModel.list(cid)).length;
            await ChapterModel.add(cid, checkTitle(title, 'title', 60), n + 1);
        } else if (op === 'addLesson') {
            const lid = chapterId || (await ChapterModel.list(cid))[0]?._id;
            if (!lid) throw new ValidationError('chapterId', null, '请先建一个章');
            const n = (await LessonModel.list(cid)).length;
            await LessonModel.add(cid, lid as ObjectId, checkTitle(title, 'title', 60), n + 1);
        } else if (op === 'renameChapter' && id) {
            await ChapterModel.update(id, { title: checkTitle(title, 'title', 60) });
        } else if (op === 'renameLesson' && id) {
            await LessonModel.update(id, { title: checkTitle(title, 'title', 60) });
        } else if (op === 'delChapter' && id) {
            await ChapterModel.remove(id, cid);
        } else if (op === 'delLesson' && id) {
            await LessonModel.remove(id, cid);
        } else if (op === 'moveChapter' && id) {
            await swapOrder(ChapterModel.coll, { courseId: cid }, id, dir === 'up' ? -1 : 1);
        } else if (op === 'moveLesson' && id) {
            const lesson: any = await LessonModel.get(id);
            if (lesson) await swapOrder(LessonModel.coll, { courseId: cid, chapterId: lesson.chapterId }, id, dir === 'up' ? -1 : 1);
        } else if (op === 'moveLessonTo' && id && chapterId) {
            await LessonModel.update(id, { chapterId });
        }
        this.response.redirect = this.url('course_chapter_admin', { cid });
    }
}

// --------------------------------------------------- 节内容（资料 + 题目）

class CourseLessonAdminHandler extends Handler {
    @param('cid', Types.ObjectId)
    @param('lid', Types.ObjectId)
    async get(domainId: string, cid: ObjectId, lid: ObjectId) {
        const course = await CourseModel.get(cid);
        if (!course) throw new NotFoundError('课程不存在');
        await ensureManage(this, course);
        const lesson = await LessonModel.get(lid);
        if (!lesson || String(lesson.courseId) !== String(cid)) throw new NotFoundError('节不存在');

        const [materials, works, chapters, lessons] = await Promise.all([
            MaterialModel.listByLesson(cid, lid),
            WorkModel.listByLesson(cid, lid),
            ChapterModel.list(cid),
            LessonModel.list(cid),
        ]);
        const allPids: number[] = [];
        for (const w of works) for (const p of w.pids || []) allPids.push(p);
        const titles = allPids.length ? await CourseModel.problemTitles(domainId, allPids) : {};

        this.response.template = 'course_lesson_admin.html';
        this.response.body = {
            course,
            lesson,
            chapters,
            lessons,
            works: works.map((w) => ({
                ...w,
                pidText: (w.pids || []).join(' '),
                kindText: WORK_TEXT[w.kind as WorkKind] || w.kind,
                dueAtText: dtLocal(w.dueAt),
                titles: (w.pids || []).map((p) => `${p}. ${titles[p] || `P${p}`}`),
            })),
            materials: materials.map((m) => ({ ...m, ext: m.ext || extOf(m.title) })),
            maxUploadMB: cfgNum('maxUploadMB', 200),
        };
    }

    @param('cid', Types.ObjectId)
    @param('lid', Types.ObjectId)
    @param('op', Types.String, true)
    @param('mid', Types.ObjectId, true)
    @param('wid', Types.ObjectId, true)
    @param('title', Types.String, true)
    @param('kind', Types.String, true)
    @param('desc', Types.String, true)
    @param('pids', Types.String, true)
    @param('dueAt', Types.String, true)
    @param('order', Types.String, true)
    @param('dir', Types.String, true)
    async post(domainId: string, cid: ObjectId, lid: ObjectId, op: string, mid: ObjectId, wid: ObjectId,
        title: string, kind: string, desc: string, pids: string, dueAt: string, order: string, dir: string) {
        const course = await CourseModel.get(cid);
        if (!course) throw new NotFoundError('课程不存在');
        await ensureManage(this, course);
        const lesson = await LessonModel.get(lid);
        if (!lesson || String(lesson.courseId) !== String(cid)) throw new NotFoundError('节不存在');
        const back = this.url('course_lesson_admin', { cid, lid });

        if (op === 'upload') {
            const files = ((this.request as any).files) || {};
            const list = files.file
                ? (Array.isArray(files.file) ? files.file : [files.file])
                : [];
            if (!list.length) throw new ValidationError('file', null, '没有收到文件');
            const maxMB = cfgNum('maxUploadMB', 200);
            let n = (await MaterialModel.listByLesson(cid, lid)).length;
            for (const f of list) {
                if (f.size > maxMB * 1024 * 1024) {
                    throw new ValidationError('file', null, `${f.originalFilename} 超过 ${maxMB}MB`);
                }
                const ext = extOf(f.originalFilename || f.newFilename || '');
                const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext ? `.${ext}` : ''}`;
                const path = `course/${cid}/${lid}/${name}`;
                // 文件本体走 Hydro 存储（本站已接到 AList），这里只存索引
                await StorageModel.put(path, f.filepath, this.user._id);
                const meta: any = await StorageModel.getMeta(path).catch(() => null);
                const storedMime = meta?.metaData?.['Content-Type'] || '';
                n += 1;
                await MaterialModel.add({
                    courseId: cid,
                    lessonId: lid,
                    title: (f.originalFilename || name).slice(0, 120),
                    storagePath: path,
                    ext,
                    size: meta?.size || f.size || 0,
                    // 存储层没给 Content-Type 时按后缀推断，否则 PDF/视频会被当成下载文件
                    mime: storedMime && storedMime !== 'application/octet-stream'
                        ? storedMime : mimeOf(ext),
                    kind: kindOf(f.originalFilename || name),
                    order: n,
                });
            }
            this.response.redirect = back;
            return;
        }

        if (op === 'delMaterial' && mid) {
            await MaterialModel.remove(mid);
        } else if (op === 'renameMaterial' && mid) {
            await MaterialModel.coll.updateOne({ _id: mid }, { $set: { title: String(title || '').slice(0, 120) } });
        } else if (op === 'moveMaterial' && mid) {
            await swapOrder(MaterialModel.coll, { courseId: cid, lessonId: lid }, mid, dir === 'up' ? -1 : 1);
        } else if (op === 'addWork') {
            const k: WorkKind = kind === 'homework' ? 'homework' : 'practice';
            const n = (await WorkModel.listByLesson(cid, lid)).length;
            await WorkModel.add({
                courseId: cid, lessonId: lid, kind: k,
                title: checkTitle(title, 'title', 80),
                desc: String(desc || '').slice(0, 2000),
                pids: parsePids(pids),
                dueAt: dueAt ? new Date(dueAt) : null,
                order: n + 1,
            });
        } else if (op === 'updateWork' && wid) {
            await WorkModel.update(wid, {
                title: checkTitle(title, 'title', 80),
                desc: String(desc || '').slice(0, 2000),
                pids: parsePids(pids),
                dueAt: dueAt ? new Date(dueAt) : null,
            });
        } else if (op === 'delWork' && wid) {
            await WorkModel.remove(wid);
        } else if (op === 'moveWork' && wid) {
            await swapOrder(WorkModel.coll, { courseId: cid, lessonId: lid }, wid, dir === 'up' ? -1 : 1);
        }
        this.response.redirect = back;
    }
}

// ---------------------------------------------------------------- 成员管理

class CourseMembersHandler extends Handler {
    @param('cid', Types.ObjectId)
    async get(domainId: string, cid: ObjectId) {
        const course = await CourseModel.get(cid);
        if (!course) throw new NotFoundError('课程不存在');
        await ensureManage(this, course);

        const [enrolls, lessons, works, groups] = await Promise.all([
            EnrollModel.listByCourse(cid),
            LessonModel.list(cid),
            WorkModel.listByCourse(cid),
            UserModel.listGroup(domainId).catch(() => []),
        ]);
        const uids = enrolls.map((e) => e.uid);
        const udict: any = uids.length ? await UserModel.getList(domainId, uids).catch(() => ({})) : {};

        const members = [];
        for (const e of enrolls) {
            const st = await lessonStatus(cid, lessons, works, e.uid, domainId).catch(() => ({}));
            const u = udict[e.uid];
            members.push({
                ...e,
                uname: u?.uname || `UID ${e.uid}`,
                displayName: u?.displayName || '',
                progress: courseProgress(lessons, st),
            });
        }

        this.response.template = 'course_members.html';
        this.response.body = {
            course, members, groups, lessonCount: lessons.length,
        };
    }

    @param('cid', Types.ObjectId)
    @param('op', Types.String, true)
    @param('uids', Types.String, true)
    @param('group', Types.String, true)
    @param('uid', Types.Int, true)
    async post(domainId: string, cid: ObjectId, op: string, uids: string, group: string, uid: number) {
        const course = await CourseModel.get(cid);
        if (!course) throw new NotFoundError('课程不存在');
        await ensureManage(this, course);

        if (op === 'remove' && uid) {
            await EnrollModel.remove(cid, uid);
        } else if (op === 'clear') {
            await EnrollModel.removeByCourse(cid);
        } else {
            // 手动加人：支持 uid 列表，也支持直接填小组名
            const targets = new Set<number>(parsePids(uids));
            if (group) {
                const groups = await UserModel.listGroup(domainId).catch(() => []);
                const g = groups.find((x) => x.name === group.trim());
                if (g) for (const u of g.uids) targets.add(u);
            }
            for (const u of targets) {
                if (u > 0) await EnrollModel.add(cid, u, 'gift', 0);
            }
        }
        this.response.redirect = this.url('course_members', { cid });
    }
}

export async function apply(ctx: Context) {
    ctx.Route('course_manage', '/manage/course', CourseManageHandler);
    ctx.Route('course_category', '/manage/course/category', CourseCategoryHandler);
    ctx.Route('course_new', '/manage/course/new', CourseNewHandler);
    ctx.Route('course_edit', '/manage/course/:cid/edit', CourseEditHandler);
    ctx.Route('course_chapter_admin', '/manage/course/:cid/chapter', CourseChapterAdminHandler);
    ctx.Route('course_lesson_admin', '/manage/course/:cid/lesson/:lid', CourseLessonAdminHandler);
    ctx.Route('course_members', '/manage/course/:cid/members', CourseMembersHandler);
}
