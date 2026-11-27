import {
    Context, Handler, NotFoundError, ObjectId, PRIV, ProblemModel, STATUS, SettingModel,
    StorageModel, Types, ValidationError, param, query,
} from 'hydrooj';
import { HomeHandler } from 'hydrooj/src/handler/home';
import { KIND_ICON, KIND_TEXT, MaterialKind, TITLE_MAX, WORK_TEXT, isViewable, mimeOf } from './data';
import { apply as applyManage } from './manage';
import {
    CategoryModel, ChapterModel, CourseModel, EnrollModel, LessonModel, MaterialModel,
    NoteModel, ProgressModel, WorkModel, cfgBool, coinModel, coinNow, courseProgress,
    lessonStatus, priceOf,
} from './model';

/**
 * 课程插件 —— 前台
 *
 * 入口：
 *   /course              课程首页（分类筛选 + 全部课程 / 我的课程）
 *   /course/mine         我的课程
 *   /course/:cid         课程页（默认看第一节）
 *   /course/:cid/lesson/:lid   某一节（资料 / 同步练习 / 课堂笔记 / 课后作业）
 *
 * 权限：课程 owner / teachers / 管理员 可以管理；其余人要「已加入」（购买或被加入）才能看内容。
 */

// ------------------------------------------------------------ 权限小工具

export async function isTeacherOrAdmin(h: Handler, course: any) {
    const uid = h.user._id;
    if (h.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM) || h.user.hasPriv(PRIV.PRIV_ALL)) return true;
    if (!course) return false;
    if (String(course.owner) === String(uid)) return true;
    return (course.teachers || []).map(String).includes(String(uid));
}

/** 能不能看课程内容：教师/管理员 → 可以；已加入 → 可以；否则报错 */
async function ensureCanView(h: Handler, course: any) {
    if (await isTeacherOrAdmin(h, course)) return true;
    if (await EnrollModel.has(course._id, h.user._id)) return true;
    throw new ValidationError('cid', null, '你还不在这个课程里，先加入课程吧');
}

/** 给课程补上模板要用的展示字段 */
async function decorateCourses(cdocs: any[], myEnrolled: Set<string>, stats: Record<string, any>) {
    const out = [];
    for (const c of cdocs) {
        const st = stats[String(c._id)] || { lessons: 0, chapters: 0, members: 0 };
        out.push({
            ...c,
            price: priceOf(c),
            chapters: st.chapters,
            lessons: st.lessons,
            members: st.members,
            enrolled: myEnrolled.has(String(c._id)),
        });
    }
    return out;
}

// ------------------------------------------------------------ 课程首页

class CourseMainHandler extends Handler {
    @query('cat', Types.String, true)
    @query('kw', Types.String, true)
    @query('tab', Types.String, true)
    async get(domainId: string, cat?: string, kw?: string, tab?: string) {
        const uid = this.user._id;
        const isLogin = this.user.hasPriv(PRIV.PRIV_USER_PROFILE);
        const tree = await CategoryModel.tree(true);

        let categoryIds: ObjectId[] | undefined;
        let currentCat: any = null;
        if (cat) {
            const all = await CategoryModel.listAll();
            const found = all.find((c) => String(c._id) === cat);
            if (found) {
                currentCat = found;
                categoryIds = await CategoryModel.selfAndChildren(found._id);
            }
        }

        const enrolls = isLogin ? await EnrollModel.listByUser(uid) : [];
        const enrolledIds = new Set(enrolls.map((e) => String(e.courseId)));

        const showMine = tab === 'mine';
        let cdocs = await CourseModel.list({
            categoryIds,
            keyword: kw,
            includeClosed: await isAdminUser(this),
        });
        if (showMine) cdocs = cdocs.filter((c) => enrolledIds.has(String(c._id)));

        const stats = await CourseModel.stats(cdocs.map((c) => c._id));
        const courses = await decorateCourses(cdocs, enrolledIds, stats);

        this.response.template = 'course_main.html';
        this.response.body = {
            tree,
            currentCat,
            cat: cat || '',
            kw: kw || '',
            tab: showMine ? 'mine' : 'all',
            courses,
            isLogin,
            coin: isLogin ? await coinNow(uid) : 0,
            totalMine: enrolledIds.size,
        };
    }
}

async function isAdminUser(h: Handler) {
    return h.user.hasPriv(PRIV.PRIV_EDIT_SYSTEM) || h.user.hasPriv(PRIV.PRIV_ALL);
}

class CourseMineHandler extends Handler {
    async get(domainId: string) {
        const uid = this.user._id;
        const enrolls = await EnrollModel.listByUser(uid);
        const ids = enrolls.map((e) => e.courseId);
        const cdocs = ids.length
            ? await CourseModel.coll.find({ _id: { $in: ids } }).sort({ order: 1, createdAt: -1 }).toArray()
            : [];
        const stats = await CourseModel.stats(cdocs.map((c) => c._id));
        const enrolledSet = new Set(ids.map(String));
        const courses = await decorateCourses(cdocs, enrolledSet, stats);

        // 我教 / 我管的课程
        const taught = await CourseModel.coll.find({
            $or: [{ owner: uid }, { teachers: uid }],
        }).sort({ createdAt: -1 }).toArray();
        const taughtStats = await CourseModel.stats(taught.map((c) => c._id));
        const teaching = await decorateCourses(taught, enrolledSet, taughtStats);

        this.response.template = 'course_mine.html';
        this.response.body = {
            courses,
            teaching,
            coin: await coinNow(uid),
        };
    }
}

// ------------------------------------------------------------ 课程页

class CourseDetailHandler extends Handler {
    @param('cid', Types.ObjectId)
    async get(domainId: string, cid: ObjectId) {
        const lessons = await LessonModel.list(cid);
        await renderCourse(this, domainId, cid, lessons.length ? String(lessons[0]._id) : null);
    }
}

class CourseLessonHandler extends Handler {
    @param('cid', Types.ObjectId)
    @param('lid', Types.ObjectId)
    async get(domainId: string, cid: ObjectId, lid: ObjectId) {
        await renderCourse(this, domainId, cid, String(lid));
    }
}

async function renderCourse(h: Handler, domainId: string, cid: ObjectId, lid: string | null) {
    const course = await CourseModel.get(cid);
    if (!course) throw new NotFoundError('课程不存在');

    const teacher = await isTeacherOrAdmin(h, course);
    const enrolled = teacher || await EnrollModel.has(cid, h.user._id);

    const [lessons, chapters, allMaterials, allWorks] = await Promise.all([
        LessonModel.list(cid),
        ChapterModel.list(cid),
        MaterialModel.listByCourse(cid),
        WorkModel.listByCourse(cid),
    ]);

    // 未加入：只能看到简介（可选放开第一节试看）
    const freeFirst = cfgBool('freeFirstLesson', false);
    let canSee = enrolled;
    let previewOnly = false;
    if (!canSee && freeFirst && lessons.length && lid && String(lessons[0]._id) === lid) {
        canSee = true;
        previewOnly = true;
    }

    const statusMap = await lessonStatus(cid, lessons, allWorks, enrolled ? h.user._id : 0, domainId);
    const progress = courseProgress(lessons, statusMap);
    const lessonIndex = LessonModel.indexMap(lessons);
    const materialCount = await MaterialModel.countByLesson(cid);

    // 目录树：章 → 节
    const tree = chapters.map((ch) => ({
        ...ch,
        lessons: lessons.filter((l) => String(l.chapterId) === String(ch._id)),
    }));
    const orphan = lessons.filter((l) => !chapters.some((ch) => String(ch._id) === String(l.chapterId)));
    if (orphan.length) {
        tree.push({ _id: 'none', title: '未分章', lessons: orphan });
    }

    let current: any = null;
    if (lid && canSee) current = lessons.find((l) => String(l._id) === lid) || null;

    // 当前节的四块内容
    let materials: any[] = [];
    let works: any[] = [];
    let problemDict: Record<number, string> = {};
    let workStatus: Record<string, { total: number, solved: number, done: boolean }> = {};
    const problemStatus: Record<number, boolean> = {};
    let note: any = null;
    const mdContents: Record<string, string> = {};

    if (current && canSee) {
        materials = allMaterials.filter((m) => String(m.lessonId) === String(current._id));
        works = allWorks.filter((w) => String(w.lessonId) === String(current._id));

        // 练习/作业的完成度：直接看有没有 AC 记录
        const allPids: number[] = [];
        for (const w of works) for (const p of w.pids || []) allPids.push(p);
        if (allPids.length) problemDict = await CourseModel.problemTitles(domainId, allPids);
        const psdict: any = h.user._id && allPids.length
            ? await ProblemModel.getListStatus(domainId, h.user._id, allPids).catch(() => ({}))
            : {};
        for (const w of works) {
            const uniq = Array.from(new Set(w.pids || []));
            let solved = 0;
            for (const pid of uniq) {
                const s = psdict[pid] || psdict[String(pid)];
                if (s && s.status === STATUS.STATUS_ACCEPTED) solved += 1;
            }
            workStatus[String(w._id)] = {
                total: uniq.length, solved, done: uniq.length > 0 && solved === uniq.length,
            };
        }
        for (const pid of allPids) {
            const s = psdict[pid] || psdict[String(pid)];
            problemStatus[pid] = !!(s && s.status === STATUS.STATUS_ACCEPTED);
        }

        // Markdown 资料：把内容读出来直接渲染在页面里
        for (const m of materials) {
            if (m.kind !== 'md' || !m.storagePath) continue;
            try {
                const stream: any = await StorageModel.get(m.storagePath);
                const chunks: Buffer[] = [];
                for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
                mdContents[String(m._id)] = Buffer.concat(chunks).toString('utf8').slice(0, 400 * 1024);
            } catch (e) {
                mdContents[String(m._id)] = '（这个 Markdown 文件读不出来，可能已经被删除了）';
            }
        }

        if (h.user._id) note = await NoteModel.get(cid, current._id, h.user._id);
    }

    const materialsView = materials.map((m) => ({
        ...m,
        kindText: KIND_TEXT[m.kind as MaterialKind] || '文件',
        icon: KIND_ICON[m.kind as MaterialKind] || '📎',
        viewable: isViewable(m.kind),
        md: mdContents[String(m._id)] || '',
        sizeText: sizeText(m.size),
    }));

    const chapterOfCurrent = current
        ? chapters.find((ch) => String(ch._id) === String(current.chapterId))
        : null;

    h.response.template = 'course_detail.html';
    h.response.body = {
        course: { ...course, price: priceOf(course) },
        // 笔记保存地址在这里算好；模板里不要对可能为空的 current 取属性（会 500）
        noteUrl: (current && canSee) ? h.url('course_note', { cid, lid: current._id }) : '',
        tree,
        lessons,
        lessonIndex,
        current,
        chapterOfCurrent,
        materials: materialsView,
        practices: works.filter((w) => w.kind === 'practice'),
        homeworks: works.filter((w) => w.kind === 'homework'),
        workStatus,
        problemDict,
        problemStatus,
        note,
        teacher,
        enrolled,
        previewOnly,
        progress,
        statusMap,
        materialCount,
        canSee,
        isLogin: h.user.hasPriv(PRIV.PRIV_USER_PROFILE),
        coin: h.user._id ? await coinNow(h.user._id) : 0,
        workText: WORK_TEXT,
        titleMax: TITLE_MAX,
    };
}

function sizeText(n: number) {
    const v = Number(n) || 0;
    if (v < 1024) return `${v} B`;
    if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
    return `${(v / 1024 / 1024).toFixed(1)} MB`;
}

// ------------------------------------------------------------ 买课 / 退课

class CourseBuyHandler extends Handler {
    @param('cid', Types.ObjectId)
    async post(domainId: string, cid: ObjectId) {
        const course = await CourseModel.get(cid);
        if (!course) throw new NotFoundError('课程不存在');
        const uid = this.user._id;
        if (await isTeacherOrAdmin(this, course)) {
            throw new ValidationError('cid', null, '你是这门课的教师，本来就能看，不用买');
        }
        if (await EnrollModel.has(cid, uid)) {
            throw new ValidationError('cid', null, '你已经在课程里了');
        }
        const price = priceOf(course);
        if (price > 0) {
            const ok = await coinModel().decr(uid, uid, price, `购买课程：${course.title}`);
            if (!ok) {
                throw new ValidationError('cid', null, `硬币不够：本课程需要 ${price} 枚，你还有 ${await coinNow(uid)} 枚`);
            }
        }
        await EnrollModel.add(cid, uid, 'buy', price);
        this.response.redirect = this.url('course_detail', { cid });
    }
}

class CourseQuitHandler extends Handler {
    @param('cid', Types.ObjectId)
    async post(domainId: string, cid: ObjectId) {
        // 退课不退钱，避免「买完看完就退」的漏洞
        await EnrollModel.remove(cid, this.user._id);
        this.response.redirect = this.url('course_main');
    }
}

// ------------------------------------------------------------ 笔记 / 进度

class CourseNoteHandler extends Handler {
    @param('cid', Types.ObjectId)
    @param('lid', Types.ObjectId)
    @param('content', Types.Content, true)
    async post(domainId: string, cid: ObjectId, lid: ObjectId, content: string) {
        const course = await CourseModel.get(cid);
        if (!course) throw new NotFoundError('课程不存在');
        await ensureCanView(this, course);
        await NoteModel.save(cid, lid, this.user._id, content || '');
        this.response.body = { success: true, at: new Date().toISOString() };
    }
}

class CourseLessonDoneHandler extends Handler {
    @param('cid', Types.ObjectId)
    @param('lid', Types.ObjectId)
    async post(domainId: string, cid: ObjectId, lid: ObjectId) {
        const course = await CourseModel.get(cid);
        if (!course) throw new NotFoundError('课程不存在');
        await ensureCanView(this, course);
        await ProgressModel.mark(cid, lid, this.user._id, this.user._id);
        this.response.redirect = this.url('course_lesson', { cid, lid });
    }
}

// ------------------------------------------------------------ 资料取用

class CourseMaterialHandler extends Handler {
    noCheckPermView = true;

    @param('mid', Types.ObjectId)
    @query('dl', Types.Boolean, true)
    async get(domainId: string, mid: ObjectId, dl?: boolean) {
        const mdoc: any = await MaterialModel.get(mid);
        if (!mdoc) throw new NotFoundError('资料不存在');
        const course = await CourseModel.get(mdoc.courseId);
        if (!course) throw new NotFoundError('课程不存在');
        // 未加入的访客不让拿文件（第一节试看除外）
        const teacher = await isTeacherOrAdmin(this, course);
        const enrolled = teacher || await EnrollModel.has(mdoc.courseId, this.user._id);
        if (!enrolled) {
            let allow = false;
            if (cfgBool('freeFirstLesson', false)) {
                const lessons = await LessonModel.list(mdoc.courseId);
                allow = lessons.length > 0 && String(lessons[0]._id) === String(mdoc.lessonId);
            }
            if (!allow) throw new ValidationError('mid', null, '你还不在这个课程里，先加入课程吧');
        }

        let stream: any;
        try {
            stream = await StorageModel.get(mdoc.storagePath);
        } catch (e) {
            throw new NotFoundError('资料文件找不到，可能已被删除');
        }
        this.response.body = stream;
        // 存储层没带 Content-Type（或只给了通用的 octet-stream）时，按后缀补一个正确的
        const stored = String(mdoc.mime || '');
        this.response.type = (stored && stored !== 'application/octet-stream')
            ? stored
            : (mimeOf(mdoc.ext || mdoc.title) || 'application/octet-stream');
        if (dl) {
            this.response.disposition = `attachment; filename="${encodeRFC5987(mdoc.title)}"`;
        } else if (mdoc.kind === 'html') {
            // 上传的 HTML 跑在独立源里，拿不到本站 cookie，避免脚本冒充学生
            this.response.addHeader('Content-Security-Policy', 'sandbox allow-scripts allow-popups allow-forms');
        } else if (mdoc.kind === 'image' && /svg/i.test(mdoc.mime || '')) {
            this.response.addHeader('Content-Security-Policy', 'sandbox');
        }
        this.response.addHeader('Cache-Control', 'private, max-age=600');
    }
}

function encodeRFC5987(str: string) {
    return encodeURIComponent(String(str || 'file'))
        .replace(/['()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
        .replace(/\*/g, '%2A');
}

// ------------------------------------------------------------------ 注册

export async function apply(ctx: Context) {
    // 后台管理在 manage.ts 里，但插件只会自动执行入口文件的 apply，得显式引进来
    await applyManage(ctx);

    ctx.inject(['setting'], (c) => {
        c.setting.SystemSetting(
            SettingModel.Setting('course', 'course.priceFactor', 1, 'float', '课程价格倍率', '课程页面填的定价 × 这个数 = 实际扣的硬币'),
            SettingModel.Setting('course', 'course.freeFirstLesson', false, 'boolean', '第一节免费试看', '打开后，还没加入课程的人也能看第一节（含资料）'),
            SettingModel.Setting('course', 'course.managePerm', 'edit_system', [
                ['edit_system', '仅超级管理员'],
                ['teacher', '超级管理员 + 课程教师'],
            ], '课程管理权限', '谁可以进后台管理课程'),
            SettingModel.Setting('course', 'course.maxUploadMB', 200, 'number', '单个资料最大体积（MB）', '上传课程资料的上限'),
        );
    });

    ctx.Route('course_main', '/course', CourseMainHandler);
    // 注意：具体路径要注册在 /course/:cid 之前，否则会被当成课程 id
    ctx.Route('course_mine', '/course/mine', CourseMineHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('course_material', '/course/material/:mid', CourseMaterialHandler);
    ctx.Route('course_lesson', '/course/:cid/lesson/:lid', CourseLessonHandler);
    ctx.Route('course_detail', '/course/:cid', CourseDetailHandler);
    ctx.Route('course_buy', '/course/:cid/buy', CourseBuyHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('course_quit', '/course/:cid/quit', CourseQuitHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('course_note', '/course/:cid/lesson/:lid/note', CourseNoteHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('course_lesson_done', '/course/:cid/lesson/:lid/done', CourseLessonDoneHandler, PRIV.PRIV_USER_PROFILE);

    ctx.injectUI('ControlPanel', 'course_manage', { icon: 'book' });
    // 顶部菜单加一个入口，学生才找得到课程首页；不想要就去
    // 系统设置 → 顶部菜单隐藏项 里填 course_main
    ctx.injectUI('Nav', 'course_main', { prefix: 'course' });

    // 首页模块：我的课程（横条）
    (HomeHandler.prototype as any).getCourse = async function getCourse(domainId: string, payload: any) {
        const uid = (this.user && this.user.hasPriv(PRIV.PRIV_USER_PROFILE)) ? this.user._id : 0;
        if (!uid) return { login: false, courses: [] };
        const enrolls = await EnrollModel.listByUser(uid);
        const ids = enrolls.slice(0, 6).map((e) => e.courseId);
        const cdocs = ids.length
            ? await CourseModel.coll.find({ _id: { $in: ids } }).toArray()
            : [];
        const rows = [];
        for (const c of cdocs) {
            const lessons = await LessonModel.list(c._id);
            const works = await WorkModel.listByCourse(c._id);
            const st = await lessonStatus(c._id, lessons, works, uid, domainId);
            rows.push({
                _id: c._id,
                title: c.title,
                lessons: lessons.length,
                progress: courseProgress(lessons, st),
            });
        }
        return { login: true, courses: rows, title: (payload && payload.title) || '我的课程' };
    };

    ctx.i18n.load('zh', {
        course_main: '课程',
        course_mine: '我的课程',
        course_detail: '课程详情',
        course_manage: '课程管理',
    });
}
