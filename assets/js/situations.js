/*
 * JusPrep: раздел «Ситуации».
 *
 * Как устроено:
 * 1. Ученик выбирает вариант и обязательно отмечает уверенность (полностью / частично / не уверен).
 * 2. После проверки видит разбор: почему его вариант кажется верным, почему он неверен,
 *    какое заблуждение за ним стоит, правило с нормой и, для вопросов анкеты, как ответили школьники.
 * 3. Все ответы хранятся в localStorage. Из них строится карта: темы, заблуждения, калибровка уверенности.
 * 4. Тренировка подбирает ситуации по приоритету: сначала уверенные ошибки, потом прочие ошибки,
 *    потом нерешённые ситуации слабых тем, потом верные ответы без уверенности.
 *
 * Данные: /assets/data/situations.js (window.JP_SITUATIONS). Язык: /tests/i18n.js (window.JP).
 * Сохранение попытки в личный кабинет: window.JP_SAVE_ATTEMPT (модуль Firebase на странице).
 */
(function () {
    "use strict";

    var D = window.JP_SITUATIONS;
    if (!D) return;

    var KZ = !!(window.JP && window.JP.isKz);
    var STORE_KEY = "jusprep_situations_v1";
    var SESSION_SIZE = 8;
    var LETTERS = ["A", "B", "C", "D"];

    function L(o) { return o ? (KZ ? (o.kz || o.ru) : o.ru) : ""; }
    function T(ru, kz) { return KZ ? kz : ru; }
    function esc(s) {
        return String(s).replace(/[&<>"']/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
    }
    function $(id) { return document.getElementById(id); }
    function pct(a, b) { return b ? Math.round(a / b * 100) : 0; }

    var TASKS = {};
    D.tasks.forEach(function (t) { TASKS[t.id] = t; });
    var TOPICS = {};
    D.topics.forEach(function (t) { TOPICS[t.id] = t; });

    var CONF = [
        { id: "full", ru: "Полностью", kz: "Толық" },
        { id: "part", ru: "Частично", kz: "Ішінара" },
        { id: "none", ru: "Не уверен(а)", kz: "Сенімсіз" }
    ];
    var CONF_NAME = { full: CONF[0], part: CONF[1], none: CONF[2] };

    /* ---------------- хранение ---------------- */

    function load() {
        try {
            var raw = localStorage.getItem(STORE_KEY);
            var data = raw ? JSON.parse(raw) : null;
            if (data && Array.isArray(data.answers)) return data;
        } catch (e) { /* хранилище недоступно или повреждено */ }
        return { answers: [] };
    }
    var store = load();
    function save() {
        try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) { /* без сохранения */ }
    }

    function latest() {
        var map = {};
        store.answers.forEach(function (a) { if (TASKS[a.id]) map[a.id] = a; });
        return map;
    }

    function kind(a) {
        if (a.ok) return a.conf === "full" ? "ok-full" : "ok-weak";
        return a.conf === "full" ? "err-full" : "err-weak";
    }

    /* ---------------- статистика ---------------- */

    function topicStats(topicId) {
        var last = latest();
        var tasks = D.tasks.filter(function (t) { return t.topic === topicId; });
        var s = { total: tasks.length, answered: 0, ok: 0, confErr: 0, guessOk: 0, strip: [] };
        tasks.forEach(function (t) {
            var a = last[t.id];
            if (!a) return;
            s.answered++;
            if (a.ok) { s.ok++; if (a.conf !== "full") s.guessOk++; }
            else if (a.conf === "full") s.confErr++;
        });
        s.strip = store.answers.filter(function (a) { return TASKS[a.id] && TASKS[a.id].topic === topicId; }).slice(-12);
        if (!s.answered) s.status = "none";
        else if (s.confErr) s.status = "conf";
        else if (s.ok / s.answered < 0.6) s.status = "weak";
        else if (s.ok / s.answered >= 0.8 && !s.guessOk) s.status = "good";
        else s.status = "fix";
        return s;
    }

    var STATUS = {
        none: { ru: "Не проверено", kz: "Тексерілмеген" },
        conf: { ru: "Есть уверенные ошибки", kz: "Сенімді қателер бар" },
        weak: { ru: "Слабая тема", kz: "Әлсіз тақырып" },
        fix:  { ru: "Нужно закрепить", kz: "Бекіту керек" },
        good: { ru: "Освоено", kz: "Меңгерілген" }
    };

    function misStats(answers) {
        var last = latest();
        var out = {};
        answers.forEach(function (a) {
            if (a.ok) return;
            var t = TASKS[a.id];
            if (!t) return;
            var opt = t.o[a.pick];
            if (!opt || !opt.mis) return;
            var m = out[opt.mis] || (out[opt.mis] = { id: opt.mis, count: 0, tasks: {} });
            m.count++;
            m.tasks[a.id] = true;
        });
        return Object.keys(out).map(function (k) {
            var m = out[k];
            var ids = Object.keys(m.tasks);
            m.fixed = ids.every(function (id) { return last[id] && last[id].ok; });
            return m;
        }).sort(function (a, b) { return (a.fixed - b.fixed) || (b.count - a.count); });
    }

    function calib(answers) {
        var c = { full: [0, 0], part: [0, 0], none: [0, 0] };
        answers.forEach(function (a) {
            if (!c[a.conf]) return;
            c[a.conf][1]++;
            if (a.ok) c[a.conf][0]++;
        });
        return c;
    }

    /* ---------------- подбор ситуаций ---------------- */

    function shuffle(arr) {
        var a = arr.slice();
        for (var i = a.length - 1; i > 0; i--) {
            var j = Math.floor(Math.random() * (i + 1));
            var x = a[i]; a[i] = a[j]; a[j] = x;
        }
        return a;
    }

    function trainingSet() {
        var last = latest();
        var weakness = {};
        D.topics.forEach(function (tp) {
            var s = topicStats(tp.id);
            weakness[tp.id] = s.answered ? s.ok / s.answered : 0.5;
        });
        function rank(t) {
            var a = last[t.id];
            if (!a) return 2 + weakness[t.topic];
            if (!a.ok && a.conf === "full") return 0;
            if (!a.ok) return 1;
            if (a.conf !== "full") return 3.5;
            return 5;
        }
        return shuffle(D.tasks)
            .map(function (t) { return { id: t.id, r: rank(t) }; })
            .sort(function (a, b) { return a.r - b.r; })
            .slice(0, SESSION_SIZE)
            .map(function (x) { return x.id; });
    }

    function topicSet(topicId) {
        var last = latest();
        function rank(t) {
            var a = last[t.id];
            if (!a) return 0;
            if (!a.ok) return a.conf === "full" ? 0.5 : 1;
            return a.conf === "full" ? 3 : 2;
        }
        return shuffle(D.tasks.filter(function (t) { return t.topic === topicId; }))
            .sort(function (a, b) { return rank(a) - rank(b); })
            .map(function (t) { return t.id; });
    }

    /* ---------------- экраны ---------------- */

    var views = { intro: $("sxIntro"), quiz: $("sxQuiz"), result: $("sxResult") };
    function show(name) {
        Object.keys(views).forEach(function (k) { views[k].hidden = k !== name; });
        window.scrollTo(0, 0);
    }

    /* ---------- карта ---------- */

    function stripHtml(list) {
        if (!list.length) return '<span class="sx-strip-empty">' + T("нет ответов", "жауап жоқ") + "</span>";
        var title = {
            "ok-full": T("верно, уверенно", "дұрыс, сенімді"),
            "ok-weak": T("верно, но без уверенности", "дұрыс, бірақ сенімсіз"),
            "err-full": T("уверенная ошибка", "сенімді қате"),
            "err-weak": T("ошибка с сомнением", "күмәнмен жіберілген қате")
        };
        return list.map(function (a) {
            var k = kind(a);
            return '<span class="sx-sq ' + k + '" title="' + esc(title[k]) + '"></span>';
        }).join("");
    }

    function calibHtml(c, withSurvey) {
        var rows = CONF.map(function (cf) {
            var a = c[cf.id][0], b = c[cf.id][1];
            var p = pct(a, b);
            var sv = D.survey.conf[cf.id];
            var sp = pct(sv[0], sv[1]);
            var bar = b
                ? '<div class="sx-bar"><span class="sx-bar-fill" style="width:' + p + '%"></span>' +
                  (withSurvey ? '<span class="sx-bar-mark" style="left:' + sp + '%" title="' + esc(T("школьники в опросе: ", "сауалнамадағы оқушылар: ") + sp + "%") + '"></span>' : "") +
                  "</div>"
                : '<div class="sx-bar sx-bar-empty"></div>';
            return '<div class="sx-cal-row">' +
                '<span class="sx-cal-label">' + esc(L(cf)) + "</span>" + bar +
                '<span class="sx-cal-num">' + (b ? T("верно ", "дұрыс ") + a + T(" из ", " / ") + b : "–") + "</span>" +
                "</div>";
        }).join("");
        var note = withSurvey
            ? '<p class="sx-small">' + T("Вертикальная черта: как часто были верны такие ответы у школьников в опросе JusPrep (61 ученик). Для «полностью уверен» это ", "Тік сызық: JusPrep сауалнамасындағы оқушыларда (61 оқушы) мұндай жауаптар қаншалықты жиі дұрыс болғанын көрсетеді. «Толық сенімді» үшін бұл ") + pct(D.survey.conf.full[0], D.survey.conf.full[1]) + "%.</p>"
            : "";
        return '<div class="sx-cal">' + rows + "</div>" + note;
    }

    function renderMap() {
        var host = $("sxMap");
        var answers = store.answers.filter(function (a) { return TASKS[a.id]; });
        $("sxTrainBtn").textContent = answers.length
            ? T("Тренировать слабые места", "Әлсіз жерлерді жаттықтыру")
            : T("Случайные ситуации", "Кездейсоқ жағдаяттар");

        if (!answers.length) {
            host.innerHTML =
                '<div class="sx-empty">' +
                "<h2>" + T("Карта знаний", "Білім картасы") + "</h2>" +
                "<p>" + T("Карта появится после первых ответов. Она покажет, в каких темах вы ошибаетесь, на какие заблуждения попадаетесь и насколько можно доверять вашей уверенности.",
                          "Карта алғашқы жауаптардан кейін пайда болады. Ол қай тақырыптарда қателесетініңізді, қандай қате түсініктерге алданатыныңызды және сеніміңізге қаншалықты сенуге болатынын көрсетеді.") + "</p>" +
                "</div>";
            return;
        }

        var topicsHtml = D.topics.map(function (tp) {
            var s = topicStats(tp.id);
            return '<li class="sx-topic-row">' +
                '<div class="sx-topic-head"><span class="sx-topic-name">' + esc(L(tp)) + "</span>" +
                '<span class="sx-status is-' + s.status + '">' + esc(L(STATUS[s.status])) + "</span></div>" +
                '<div class="sx-topic-body"><span class="sx-strip">' + stripHtml(s.strip) + "</span>" +
                '<span class="sx-topic-count">' + (s.answered ? T("верно ", "дұрыс ") + s.ok + T(" из ", " / ") + s.answered : T("0 из ", "0 / ") + s.total) + "</span></div>" +
                "</li>";
        }).join("");

        var mis = misStats(store.answers);
        var misHtml = mis.length
            ? '<ul class="sx-mis-list">' + mis.map(function (m) {
                var info = D.misconceptions[m.id];
                return '<li class="sx-mis' + (m.fixed ? " is-fixed" : "") + '">' +
                    '<div class="sx-mis-head"><span class="sx-mis-title">«' + esc(L(info)) + "»</span>" +
                    '<span class="sx-mis-count">' + (m.fixed ? T("исправлено", "түзетілді") : T("выбрано: ", "таңдалды: ") + m.count) + "</span></div>" +
                    '<p class="sx-mis-fix">' + esc(L(info.fix)) + "</p></li>";
            }).join("") + "</ul>"
            : '<p class="sx-small">' + T("Пока ни одного: вы не выбирали варианты, за которыми стоят типичные заблуждения.", "Әзірге жоқ: сіз типтік қате түсініктерге негізделген нұсқаларды таңдамадыңыз.") + "</p>";

        var last = latest();
        var lastList = Object.keys(last).map(function (k) { return last[k]; });

        host.innerHTML =
            '<div class="sx-map-head"><h2>' + T("Карта знаний", "Білім картасы") + "</h2>" +
            '<button type="button" class="sx-link" id="sxReset">' + T("Сбросить результаты", "Нәтижелерді тазарту") + "</button></div>" +
            '<div class="sx-map"><div class="sx-side">' +
                '<section class="sx-panel"><h3>' + T("Темы", "Тақырыптар") + "</h3>" +
                    '<ul class="sx-topics">' + topicsHtml + "</ul>" +
                    '<p class="sx-legend">' +
                        '<span><span class="sx-sq ok-full"></span>' + T("верно, уверенно", "дұрыс, сенімді") + "</span>" +
                        '<span><span class="sx-sq ok-weak"></span>' + T("верно, без уверенности", "дұрыс, сенімсіз") + "</span>" +
                        '<span><span class="sx-sq err-weak"></span>' + T("ошибка с сомнением", "күмәнді қате") + "</span>" +
                        '<span><span class="sx-sq err-full"></span>' + T("уверенная ошибка", "сенімді қате") + "</span>" +
                    "</p>" +
                "</section>" +
                '<section class="sx-panel"><h3>' + T("Можно ли доверять уверенности", "Сенімге сенуге бола ма") + "</h3>" +
                    '<p class="sx-small">' + T("По последнему ответу на каждую ситуацию.", "Әр жағдаятқа берілген соңғы жауап бойынша.") + "</p>" +
                    calibHtml(calib(lastList), true) +
                "</section>" +
                "</div>" +
                '<div class="sx-side">' +
                    '<section class="sx-panel"><h3>' + T("Ваши заблуждения", "Сіздің қате түсініктеріңіз") + "</h3>" + misHtml + "</section>" +
                "</div>" +
            "</div>";

        var reset = $("sxReset");
        reset.addEventListener("click", function () {
            if (reset.dataset.armed) {
                store = { answers: [] };
                save();
                renderMap();
                renderTopics();
                return;
            }
            reset.dataset.armed = "1";
            reset.textContent = T("Нажмите ещё раз, чтобы удалить все ответы", "Барлық жауапты өшіру үшін тағы басыңыз");
            setTimeout(function () {
                if (!reset.isConnected) return;
                delete reset.dataset.armed;
                reset.textContent = T("Сбросить результаты", "Нәтижелерді тазарту");
            }, 4000);
        });
    }

    function renderTopics() {
        var last = latest();
        $("sxTopicList").innerHTML = D.topics.map(function (tp) {
            var tasks = D.tasks.filter(function (t) { return t.topic === tp.id; });
            var done = tasks.filter(function (t) { return last[t.id]; }).length;
            return '<li class="jp-row sx-topic-pick">' +
                '<div><h3>' + esc(L(tp)) + "</h3>" +
                "<p>" + T("Ситуаций: ", "Жағдаяттар: ") + tasks.length + (done ? T(", решено ", ", шешілгені ") + done : "") + "</p></div>" +
                '<button type="button" class="sx-btn sx-btn-ghost" data-topic="' + tp.id + '">' + T("Решать", "Шешу") + "</button>" +
                "</li>";
        }).join("");
    }

    /* ---------- сессия ---------- */

    var session = null;

    function start(mode, ids, label) {
        session = { mode: mode, ids: ids, i: 0, results: [], label: label };
        show("quiz");
        renderTask();
    }

    function renderTask() {
        var id = session.ids[session.i];
        var t = TASKS[id];
        var order = shuffle([0, 1, 2, 3]);
        session.cur = { id: id, order: order, pick: null, conf: null, done: false };

        var n = session.ids.length;
        var optsHtml = order.map(function (orig, pos) {
            return '<button type="button" class="sx-opt" role="radio" aria-checked="false" data-orig="' + orig + '">' +
                '<span class="sx-opt-letter" aria-hidden="true">' + LETTERS[pos] + "</span>" +
                '<span class="sx-opt-text">' + esc(L(t.o[orig].t)) + "</span></button>";
        }).join("");
        var confHtml = CONF.map(function (cf) {
            return '<button type="button" class="sx-conf-btn" role="radio" aria-checked="false" data-conf="' + cf.id + '">' + esc(L(cf)) + "</button>";
        }).join("");

        $("sxQuizBody").innerHTML =
            '<div class="sx-q-meta"><span class="sx-chip">' + esc(L(TOPICS[t.topic])) + "</span>" +
            '<span class="sx-counter">' + T("Ситуация ", "Жағдаят ") + (session.i + 1) + T(" из ", " / ") + n + "</span></div>" +
            '<div class="sx-progress" aria-hidden="true"><span style="width:' + (session.i / n * 100) + '%"></span></div>' +
            '<article class="sx-card">' +
                '<p class="sx-situation">' + esc(L(t.s)) + "</p>" +
                '<h2 class="sx-question" id="sxQuestion">' + esc(L(t.q)) + "</h2>" +
                '<div class="sx-opts" role="radiogroup" aria-labelledby="sxQuestion">' + optsHtml + "</div>" +
                '<div class="sx-conf" role="radiogroup" aria-labelledby="sxConfLabel">' +
                    '<span class="sx-conf-label" id="sxConfLabel">' + T("Насколько вы уверены в ответе?", "Жауабыңызға қаншалықты сенімдісіз?") + "</span>" +
                    '<div class="sx-conf-btns">' + confHtml + "</div>" +
                "</div>" +
                '<div class="sx-actions"><span class="sx-hint" id="sxHint">' + T("Выберите вариант и отметьте уверенность", "Нұсқаны таңдап, сенімділікті белгілеңіз") + "</span>" +
                '<button type="button" class="sx-btn" id="sxCheck" disabled>' + T("Проверить", "Тексеру") + "</button></div>" +
            "</article>" +
            '<div id="sxFeedback"></div>';

        var body = $("sxQuizBody");
        body.querySelectorAll(".sx-opt").forEach(function (b) {
            b.addEventListener("click", function () { pickOption(+b.dataset.orig); });
        });
        body.querySelectorAll(".sx-conf-btn").forEach(function (b) {
            b.addEventListener("click", function () { pickConf(b.dataset.conf); });
        });
        $("sxCheck").addEventListener("click", check);
        var first = body.querySelector(".sx-opt");
        if (first) first.focus({ preventScroll: true });
    }

    function pickOption(orig) {
        var c = session.cur;
        if (c.done) return;
        c.pick = orig;
        document.querySelectorAll(".sx-opt").forEach(function (b) {
            var on = +b.dataset.orig === orig;
            b.classList.toggle("is-picked", on);
            b.setAttribute("aria-checked", on ? "true" : "false");
        });
        updateCheck();
    }

    function pickConf(conf) {
        var c = session.cur;
        if (c.done) return;
        c.conf = conf;
        document.querySelectorAll(".sx-conf-btn").forEach(function (b) {
            var on = b.dataset.conf === conf;
            b.classList.toggle("is-picked", on);
            b.setAttribute("aria-checked", on ? "true" : "false");
        });
        updateCheck();
    }

    function updateCheck() {
        var c = session.cur;
        var ready = c.pick !== null && c.conf !== null;
        $("sxCheck").disabled = !ready;
        $("sxHint").textContent = ready ? "" :
            (c.pick === null ? T("Выберите вариант ответа", "Жауап нұсқасын таңдаңыз") : T("Отметьте, насколько вы уверены", "Қаншалықты сенімді екеніңізді белгілеңіз"));
    }

    function check() {
        var c = session.cur;
        if (c.done || c.pick === null || c.conf === null) return;
        c.done = true;
        var t = TASKS[c.id];
        var correct = t.o.findIndex(function (o) { return o.ok; });
        var ok = c.pick === correct;
        var rec = { id: c.id, pick: c.pick, ok: ok, conf: c.conf, at: Date.now(), mode: session.mode };
        store.answers.push(rec);
        save();
        session.results.push(rec);

        document.querySelectorAll(".sx-opt").forEach(function (b) {
            var orig = +b.dataset.orig;
            b.disabled = true;
            if (orig === correct) b.classList.add("is-right");
            else if (orig === c.pick) b.classList.add("is-wrong");
            else b.classList.add("is-dim");
        });
        document.querySelectorAll(".sx-conf-btn").forEach(function (b) { b.disabled = true; });
        $("sxCheck").hidden = true;
        $("sxHint").textContent = "";

        renderFeedback(t, rec, correct);
    }

    function verdictHtml(rec) {
        var k = kind(rec);
        var text = {
            "ok-full": T("Верно, и вы были уверены.", "Дұрыс, әрі сіз сенімді болдыңыз."),
            "ok-weak": T("Верно, но без полной уверенности. Ситуация вернётся в тренировке, чтобы знание стало твёрдым.", "Дұрыс, бірақ толық сенімсіз. Білім берік болу үшін жағдаят жаттығуда қайта шығады."),
            "err-full": T("Уверенная ошибка. Это самый опасный тип ошибки: в жизни такой ответ не стали бы проверять.", "Сенімді қате. Бұл қатенің ең қауіпті түрі: өмірде мұндай жауапты ешкім тексермес еді."),
            "err-weak": T("Ошибка, но вы сомневались. Сомнение сработало правильно: в похожей ситуации стоит проверить норму.", "Қате, бірақ сіз күмәндандыңыз. Күмән дұрыс жұмыс істеді: ұқсас жағдайда норманы тексерген жөн.")
        }[k];
        return '<p class="sx-verdict ' + k + '" role="status">' + text + "</p>";
    }

    function surveyHtml(t, order) {
        if (!t.survey || !D.survey.items[t.survey]) return "";
        var it = D.survey.items[t.survey];
        var n = D.survey.n;
        var rows = order.map(function (orig, pos) {
            var count = it.opts[orig];
            var p = pct(count, n);
            var isOk = !!t.o[orig].ok;
            return '<div class="sx-sv-row' + (isOk ? " is-ok" : "") + '">' +
                '<span class="sx-sv-letter">' + LETTERS[pos] + "</span>" +
                '<div class="sx-bar"><span class="sx-bar-fill" style="width:' + p + '%"></span></div>' +
                '<span class="sx-sv-num">' + p + "%</span></div>";
        }).join("");
        var otherP = pct(it.other, n);
        return '<section class="sx-fb-block"><h4>' + T("Как ответили школьники", "Оқушылар қалай жауап берді") + "</h4>" +
            rows +
            '<p class="sx-small">' + esc(L(D.survey.label)) +
            (it.other ? T(". Ещё ", ". Тағы ") + otherP + T("% отметили несколько вариантов или пропустили вопрос.", "% бірнеше нұсқа белгіледі немесе сұрақты өткізіп жіберді.") : ".") + "</p></section>";
    }

    function renderFeedback(t, rec, correct) {
        var chosen = t.o[rec.pick];
        var html = verdictHtml(rec);

        if (!rec.ok) {
            var mis = chosen.mis ? D.misconceptions[chosen.mis] : null;
            html += '<section class="sx-fb-block sx-fb-trap">' +
                (mis ? '<p class="sx-mis-chip">' + T("Заблуждение: ", "Қате түсінік: ") + "«" + esc(L(mis)) + "»</p>" : "") +
                "<h4>" + T("Почему ваш вариант кажется верным", "Неге сіздің нұсқаңыз дұрыс сияқты көрінеді") + "</h4>" +
                "<p>" + esc(L(chosen.seem)) + "</p>" +
                "<h4>" + T("Почему он неверен", "Неге ол қате") + "</h4>" +
                "<p>" + esc(L(chosen.fail)) + "</p>" +
                "</section>";
        }

        html += '<section class="sx-fb-block sx-fb-rule">' +
            "<h4>" + T("Верный ответ", "Дұрыс жауап") + "</h4>" +
            '<p class="sx-right-answer">' + esc(L(t.o[correct].t)) + "</p>" +
            "<p>" + esc(L(t.rule)) + "</p>" +
            '<p class="sx-norm"><span>' + T("Норма", "Норма") + "</span>" + esc(L(t.norm)) + "</p>" +
            "</section>";

        if (t.act) {
            html += '<section class="sx-fb-block sx-fb-act"><h4>' + T("Что делать на практике", "Іс жүзінде не істеу керек") + "</h4><p>" + esc(L(t.act)) + "</p></section>";
        }

        html += surveyHtml(t, session.cur.order);

        var others = session.cur.order.filter(function (orig) { return orig !== correct && orig !== rec.pick; });
        if (others.length) {
            html += '<details class="sx-others"><summary>' + T("Разбор остальных вариантов", "Қалған нұсқаларды талдау") + "</summary>" +
                others.map(function (orig) {
                    var o = t.o[orig];
                    var pos = session.cur.order.indexOf(orig);
                    var m = o.mis ? D.misconceptions[o.mis] : null;
                    return '<div class="sx-other"><p class="sx-other-title"><b>' + LETTERS[pos] + ".</b> " + esc(L(o.t)) + "</p>" +
                        "<p><span class=\"sx-k\">" + T("Кажется верным: ", "Дұрыс сияқты: ") + "</span>" + esc(L(o.seem)) + "</p>" +
                        "<p><span class=\"sx-k\">" + T("На деле: ", "Шын мәнінде: ") + "</span>" + esc(L(o.fail)) + "</p>" +
                        (m ? '<p class="sx-small">' + T("Заблуждение: ", "Қате түсінік: ") + "«" + esc(L(m)) + "»</p>" : "") +
                        "</div>";
                }).join("") + "</details>";
        }

        var lastOne = session.i === session.ids.length - 1;
        html += '<div class="sx-actions"><button type="button" class="sx-btn" id="sxNext">' +
            (lastOne ? T("Посмотреть итог", "Қорытындыны көру") : T("Следующая ситуация", "Келесі жағдаят")) + "</button></div>";

        var fb = $("sxFeedback");
        fb.innerHTML = html;
        $("sxNext").addEventListener("click", next);
        var verdict = fb.querySelector(".sx-verdict");
        if (verdict && verdict.scrollIntoView) verdict.scrollIntoView({ behavior: "smooth", block: "start" });
        $("sxNext").focus({ preventScroll: true });
    }

    function next() {
        if (session.i < session.ids.length - 1) {
            session.i++;
            renderTask();
            window.scrollTo(0, 0);
        } else {
            finish();
        }
    }

    /* ---------- итог ---------- */

    function finish() {
        var res = session.results;
        var okN = res.filter(function (r) { return r.ok; }).length;
        var c = calib(res);
        var confErr = res.filter(function (r) { return !r.ok && r.conf === "full"; });
        var mis = misStats(res);

        var fullB = c.full[1], fullE = c.full[1] - c.full[0];
        var calibLine = fullB
            ? T("Ответов с полной уверенностью: " + fullB + ", из них ошибочных: " + fullE + ".",
                "Толық сенімді жауаптар: " + fullB + ", оның ішінде қатесі: " + fullE + ".")
            : T("Вы ни разу не отметили полную уверенность.", "Сіз бірде-бір рет толық сенімділікті белгілемедіңіз.");

        var confErrHtml = confErr.length
            ? '<ul class="sx-cerr">' + confErr.map(function (r) {
                var t = TASKS[r.id];
                var correct = t.o.findIndex(function (o) { return o.ok; });
                return "<li><p class=\"sx-chip-line\"><span class=\"sx-chip\">" + esc(L(TOPICS[t.topic])) + "</span></p>" +
                    "<p class=\"sx-cerr-s\">" + esc(L(t.s)) + "</p>" +
                    "<p class=\"sx-cerr-q\">" + esc(L(t.q)) + "</p>" +
                    "<p><span class=\"sx-k\">" + T("Вы ответили: ", "Сіздің жауабыңыз: ") + "</span>" + esc(L(t.o[r.pick].t)) + "</p>" +
                    "<p><span class=\"sx-k\">" + T("Верно: ", "Дұрысы: ") + "</span>" + esc(L(t.o[correct].t)) + "</p></li>";
            }).join("") + "</ul>"
            : '<p class="sx-small">' + T("Уверенных ошибок нет.", "Сенімді қате жоқ.") + "</p>";

        var misHtml = mis.length
            ? '<ul class="sx-mis-list">' + mis.map(function (m) {
                var info = D.misconceptions[m.id];
                return '<li class="sx-mis"><div class="sx-mis-head"><span class="sx-mis-title">«' + esc(L(info)) + "»</span></div>" +
                    '<p class="sx-mis-fix">' + esc(L(info.fix)) + "</p></li>";
            }).join("") + "</ul>"
            : '<p class="sx-small">' + T("В этой серии вы не попались ни на одно типичное заблуждение.", "Бұл сериямда сіз бірде-бір типтік қате түсінікке алданбадыңыз.") + "</p>";

        $("sxResultBody").innerHTML =
            "<h1>" + T("Итог", "Қорытынды") + "</h1>" +
            '<p class="sx-score">' + T("Верно ", "Дұрыс ") + "<b>" + okN + "</b>" + T(" из ", " / ") + res.length + "</p>" +
            '<div class="sx-result-grid"><div class="sx-side">' +
                '<section class="sx-panel"><h3>' + T("Уверенность и правильность", "Сенімділік пен дұрыстық") + "</h3>" +
                    "<p>" + calibLine + "</p>" + calibHtml(c, true) + "</section>" +
                '<section class="sx-panel"><h3>' + T("Заблуждения в этой серии", "Осы сериядағы қате түсініктер") + "</h3>" + misHtml + "</section>" +
                "</div>" +
                '<section class="sx-panel"><h3>' + T("Уверенные ошибки", "Сенімді қателер") + "</h3>" +
                    '<p class="sx-small">' + T("Их стоит разобрать первыми: в тренировке они придут раньше остальных.", "Оларды бірінші талдаған жөн: жаттығуда олар басқалардан бұрын шығады.") + "</p>" +
                    confErrHtml + "</section>" +
            "</div>" +
            '<div class="sx-start">' +
                '<button type="button" class="sx-btn" id="sxResTrain">' + T("Тренировать слабые места", "Әлсіз жерлерді жаттықтыру") + "</button>" +
                '<button type="button" class="sx-btn sx-btn-ghost" id="sxResMap">' + T("Открыть карту знаний", "Білім картасын ашу") + "</button>" +
            "</div>" +
            '<p class="jp-save" id="sxSave" hidden></p>';

        $("sxResTrain").addEventListener("click", function () { start("train", trainingSet()); });
        $("sxResMap").addEventListener("click", openIntro);
        show("result");

        var title = {
            diag: T("Правовые ситуации: диагностика", "Құқықтық жағдаяттар: диагностика"),
            train: T("Правовые ситуации: тренировка", "Құқықтық жағдаяттар: жаттығу"),
            topic: T("Правовые ситуации: ", "Құқықтық жағдаяттар: ") + (session.label || "")
        }[session.mode] + " [" + res.length + T(" сит.]", " жағд.]");

        if (typeof window.JP_SAVE_ATTEMPT === "function") {
            var box = $("sxSave");
            window.JP_SAVE_ATTEMPT(title, okN, res.length).then(function (state) {
                box.hidden = false;
                box.dataset.state = state;
                box.textContent = state === "ok"
                    ? T("Результат сохранён в личном кабинете.", "Нәтиже жеке кабинетте сақталды.")
                    : state === "off"
                        ? T("Вы не вошли в аккаунт: результат сохранён только в этом браузере.", "Сіз аккаунтқа кірмегенсіз: нәтиже тек осы браузерде сақталды.")
                        : T("Не удалось сохранить результат в личном кабинете. В этом браузере он сохранён.", "Нәтижені жеке кабинетте сақтау мүмкін болмады. Осы браузерде сақталды.");
            });
        }
    }

    function openIntro() {
        renderMap();
        renderTopics();
        show("intro");
    }

    /* ---------------- события ---------------- */

    $("sxDiagBtn").addEventListener("click", function () { start("diag", D.diagnostic.slice()); });
    $("sxTrainBtn").addEventListener("click", function () { start("train", trainingSet()); });
    $("sxTopicList").addEventListener("click", function (e) {
        var b = e.target.closest("[data-topic]");
        if (!b) return;
        var tp = TOPICS[b.dataset.topic];
        start("topic", topicSet(tp.id), L(tp));
    });
    $("sxQuit").addEventListener("click", openIntro);

    document.addEventListener("keydown", function (e) {
        if (views.quiz.hidden || !session || !session.cur) return;
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        var tag = (e.target && e.target.tagName) || "";
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        var c = session.cur;
        if (!c.done && /^[1-4]$/.test(e.key)) {
            pickOption(c.order[+e.key - 1]);
        } else if (e.key === "Enter" && e.target && e.target.tagName !== "BUTTON" && e.target.tagName !== "SUMMARY") {
            if (!c.done && !$("sxCheck").disabled) check();
            else if (c.done && $("sxNext")) next();
        }
    });

    var count = $("sxCountTasks");
    if (count) count.textContent = D.tasks.length;
    var countDiag = $("sxCountDiag");
    if (countDiag) countDiag.textContent = D.diagnostic.length;

    openIntro();
})();
