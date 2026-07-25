/**
 * 专升本高等数学 · AI 答疑老师
 */
var App = (function() {
    var state = {
        sessionId: null,
        isStreaming: false,
        userScrolled: false,
        pendingContent: null,
        renderTimer: null,
        abortController: null,
        currentChapter: 'all',
        province: '',
        provinceLevel: '',  // actual value sent to API (empty or "shandong_I")
        provinces: [],
        provinceLevels: [], // levels for multi-level province
        pendingProvince: '' // province before levels are loaded
    };

    var $ = function(sel, ctx) { return (ctx || document).querySelector(sel); };
    var $$ = function(sel, ctx) {
        return Array.prototype.slice.call((ctx || document).querySelectorAll(sel));
    };
    var dom = {};

    function cacheDom() {
        dom.messagesContainer = $('#messagesContainer');
        dom.welcomeMessage = $('#welcomeMessage');
        dom.suggestions = $('#suggestions');
        dom.messageInput = $('#messageInput');
        dom.sendBtn = $('#sendBtn');
        dom.resetBtn = $('#resetBtn');
        dom.toast = $('#toast');
        dom.chapterList = $('#chapterList');
        dom.sidebar = $('#sidebar');
        dom.sidebarBackdrop = $('#sidebarBackdrop');
        dom.menuBtn = $('#menuBtn');
        dom.chatStatus = $('#chatStatus');
        dom.provinceSelect = $('#provinceSelect');
        dom.levelSelect = document.getElementById('levelSelect');
        // Smart scroll: pause auto-follow when user starts scrolling
        // Listen for touch/mouse/wheel to catch scrolling BEFORE it happens
        function pauseAutoScroll() {
            if (state.isStreaming) {
                state.userScrolled = true;
            }
        }
        function resumeAutoScroll() {
            var el = dom.messagesContainer;
            var atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            if (atBottom) {
                state.userScrolled = false;
            }
        }
        dom.messagesContainer.addEventListener('touchstart', pauseAutoScroll, {passive: true});
        dom.messagesContainer.addEventListener('wheel', pauseAutoScroll, {passive: true});
        dom.messagesContainer.addEventListener('scroll', resumeAutoScroll, {passive: true});
        // Also catch mousedown for trackpad users
        dom.messagesContainer.addEventListener('mousedown', function() {
            if (state.isStreaming) {
                // Only pause if they might be about to scroll
                state.userScrolled = true;
                // Auto-reset after a short delay if no scroll happened
                setTimeout(function() {
                    resumeAutoScroll();
                }, 300);
            }
        });
    }

    var toastTimer = null;
    function showToast(msg, duration) {
        duration = duration || 2500;
        dom.toast.textContent = msg;
        dom.toast.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function() { dom.toast.classList.remove('show'); }, duration);
    }

    /* ===================================================
     * Custom Markdown + Math Renderer
     * Does NOT use the 'marked' library to avoid conflicts.
     * Handles: bold, italic, code, lists, headers, links,
     *          line breaks, paragraphs, and LaTeX math.
     * =================================================== */
    function renderContent(text) {
        if (!text) return '';

        // Step 1: Collect all LaTeX math expressions
        var mathBlocks = [];
        var mathInlines = [];

        // Replace display math: \[...\] and $$...$$ with unique markers
        text = text.replace(/\\\[[\s\S]*?\\\]/g, function(m) {
            var id = mathBlocks.length;
            mathBlocks.push(m.slice(2, -2));
            return '|||MBD' + id + '|||';
        });
        text = text.replace(/\$\$[\s\S]*?\$\$/g, function(m) {
            var id = mathBlocks.length;
            mathBlocks.push(m.slice(2, -2));
            return '|||MBD' + id + '|||';
        });

        // Replace inline math: \(...\) and $...$
        text = text.replace(/\\\([\s\S]*?\\\)/g, function(m) {
            var id = mathInlines.length;
            mathInlines.push(m.slice(2, -2));
            return '|||MII' + id + '|||';
        });
        text = text.replace(/\$(?!\$)[\s\S]*?\$/g, function(m) {
            var id = mathInlines.length;
            mathInlines.push(m.slice(1, -1));
            return '|||MII' + id + '|||';
        });

        // Step 2: Use the browser's DOMParser to safely handle HTML creation
        // First, escape HTML special chars (but protect our markers)
        text = text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');

        // Step 3: Apply simple markdown
        // Headers
        text = text.replace(/^### (.+)$/gm, '<h3>$1</h3>');
        text = text.replace(/^## (.+)$/gm, '<h2>$1</h2>');
        text = text.replace(/^# (.+)$/gm, '<h1>$1</h1>');

        // Bold / italic (order matters: bold first, then italic)
        text = text.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
        text = text.replace(/__(.+?)__/g, '<strong>$1</strong>');
        text = text.replace(/\*(.+?)\*/g, '<em>$1</em>');
        text = text.replace(/_(.+?)_/g, '<em>$1</em>');

        // Code
        text = text.replace(/\`\`\`([\s\S]*?)\`\`\`/g, '<pre><code>$1</code></pre>');
        text = text.replace(/\`([^\`]+)\`/g, '<code>$1</code>');

        // Links
        text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank">$1</a>');

        // Lists
        text = text.replace(/^- (.+)$/gm, '<li>$1</li>');
        text = text.replace(/^\* (.+)$/gm, '<li>$1</li>');
        text = text.replace(/((?:<li>.*?<\/li>\n?)+)/g, '<ul>$1</ul>');

        // Horizontal rules
        text = text.replace(/^---$/gm, '<hr>');
        text = text.replace(/^\*\*\*$/gm, '<hr>');

        // Blockquotes
        text = text.replace(/^> (.+)$/gm, '<blockquote>$1</blockquote>');

        // Step 4: Paragraphs and line breaks
        // Blank lines = paragraph breaks
        var blocks = text.split(/\n\n+/);
        for (var i = 0; i < blocks.length; i++) {
            blocks[i] = blocks[i].trim();
            if (!blocks[i]) continue;
            // Preserve existing block-level elements
            if (!/^<(h[1-6]|ul|ol|li|pre|blockquote|hr|p)/i.test(blocks[i])) {
                blocks[i] = '<p>' + blocks[i].replace(/\n/g, '<br>') + '</p>';
            }
        }
        text = blocks.join('\n');

        // Step 5: Restore display math with KaTeX
        if (typeof katex !== 'undefined') {
            for (var i = 0; i < mathBlocks.length; i++) {
                try {
                    var rendered = katex.renderToString(mathBlocks[i], {
                        displayMode: true, throwOnError: false, output: 'html'
                    });
                    text = text.split('|||MBD' + i + '|||').join(rendered);
                } catch (e) {
                    text = text.split('|||MBD' + i + '|||').join(
                        '<span style="color:var(--error);">' + mathBlocks[i] + '</span>'
                    );
                }
            }
            // Inline math
            for (var i = 0; i < mathInlines.length; i++) {
                try {
                    // Force limits to display below (like textbook style)
                    var latexIn = mathInlines[i]
                        .replace(/\\lim(?!its)/g, '\\lim\\limits')
                        .replace(/\\sum(?!its)/g, '\\sum\\limits')
                        .replace(/\\prod(?!its)/g, '\\prod\\limits')
                        .replace(/\\int(?!its)/g, '\\int\\limits')
                        .replace(/\\iint(?!its)/g, '\\iint\\limits')
                        .replace(/\\iiint(?!its)/g, '\\iiint\\limits');
                    var rendered = katex.renderToString(latexIn, {
                        displayMode: false, throwOnError: false, output: 'html'
                    });
                    text = text.split('|||MII' + i + '|||').join(rendered);
                } catch (e) {
                    text = text.split('|||MII' + i + '|||').join(
                        '<span style="color:var(--error);">' + mathInlines[i] + '</span>'
                    );
                }
            }
        } else {
            // Fallback: show raw LaTeX
            for (var i = 0; i < mathBlocks.length; i++) {
                text = text.split('|||MBD' + i + '|||').join('$$' + mathBlocks[i] + '$$');
            }
            for (var i = 0; i < mathInlines.length; i++) {
                text = text.split('|||MII' + i + '|||').join('$' + mathInlines[i] + '$');
            }
        }

        return text;
    }
    function renderLatex(latex, displayMode) {
        if (typeof katex !== 'undefined') {
            try {
                return katex.renderToString(latex, {
                    displayMode: displayMode,
                    throwOnError: false,
                    output: 'html'
                });
            } catch (e) {
                return '<span style="color:var(--error);">' + escapeHtml(latex) + '</span>';
            }
        }
        return '$' + escapeHtml(latex) + '$';
    }

    function escapeHtml(text) {
        var d = document.createElement('div');
        d.textContent = text;
        return d.innerHTML;
    }

    /* -------- Chapter navigation -------- */
    var chapterSuggestions = {
        all: ['\u6781\u9650\u7684\u6982\u5FF5\u4E0E\u8FD0\u7B97\u6CD5\u5219', '\u7528\u6D1B\u5FC5\u8FBE\u6CD5\u5219\u6C42\u6781\u9650', '\u6C42\u5BFC\u516C\u5F0F\u4E0E\u94FE\u5F0F\u6CD5\u5219', '\u4E0D\u5B9A\u79EF\u5206\u7684\u5206\u90E8\u79EF\u5206\u6CD5'],
        '1': ['\u6C42\u6781\u9650 lim(x->0) sin x / x', '\u7B49\u4EF7\u65E0\u7A77\u5C0F\u4EE3\u6362\u6C42\u6781\u9650', '\u5224\u65AD\u95F4\u65AD\u70B9\u7C7B\u578B', '\u7528\u96F6\u70B9\u5B9A\u7406\u8BC1\u660E\u65B9\u7A0B\u6709\u6839'],
        '2': ['\u590D\u5408\u51FD\u6570\u6C42\u5BFC\u4E3E\u4F8B', '\u9690\u51FD\u6570\u6C42\u5BFC\u65B9\u6CD5', '\u7528\u62C9\u683C\u6717\u65E5\u4E2D\u503C\u5B9A\u7406\u8BC1\u660E', '\u6C42\u51FD\u6570\u7684\u6781\u503C\u4E0E\u5355\u8C03\u533A\u95F4'],
        '3': ['\u7528\u51D1\u5FAE\u5206\u6CD5\u6C42\u4E0D\u5B9A\u79EF\u5206', '\u7528\u5206\u90E8\u79EF\u5206\u6CD5\u6C42\u4E0D\u5B9A\u79EF\u5206', '\u8BA1\u7B97\u5B9A\u79EF\u5206', '\u6C42\u66F2\u7EBF\u56F4\u6210\u56FE\u5F62\u7684\u9762\u79EF'],
        '4': ['\u53EF\u5206\u79BB\u53D8\u91CF\u5FAE\u5206\u65B9\u7A0B\u89E3\u6CD5', '\u4E00\u9636\u7EBF\u6027\u5FAE\u5206\u65B9\u7A0B\u901A\u89E3\u516C\u5F0F', '\u4E8C\u9636\u5E38\u7CFB\u6570\u9F50\u6B21\u5FAE\u5206\u65B9\u7A0B', '\u975E\u9F50\u6B21\u5FAE\u5206\u65B9\u7A0B\u7279\u89E3\u6C42\u6CD5'],
        '5': ['\u5411\u91CF\u7684\u6570\u91CF\u79EF\u4E0E\u5411\u91CF\u79EF', '\u6C42\u5E73\u9762\u65B9\u7A0B', '\u6C42\u7A7A\u95F4\u76F4\u7EBF\u65B9\u7A0B', '\u70B9\u4E0E\u5E73\u9762\u7684\u4F4D\u7F6E\u5173\u7CFB'],
        '6': ['\u6C42\u504F\u5BFC\u6570\u4E3E\u4F8B', '\u591A\u5143\u51FD\u6570\u6781\u503C\u5224\u522B\u6CD5', '\u7528\u62C9\u683C\u6717\u65E5\u4E58\u6570\u6CD5\u6C42\u6781\u503C', '\u8BA1\u7B97\u4E8C\u91CD\u79EF\u5206'],
        '7': ['\u6B63\u9879\u7EA7\u6570\u7684\u6BD4\u503C\u5BA1\u655B\u6CD5', '\u4EA4\u9519\u7EA7\u6570\u7684\u83B1\u5E03\u5C3C\u8328\u5224\u522B\u6CD5', '\u6C42\u5E42\u7EA7\u6570\u7684\u6536\u655B\u534A\u5F84', '\u51FD\u6570\u7684\u9EA6\u514B\u52B3\u6797\u5C55\u5F00']
    };

    function setupChapterNav() {
        // Use event delegation on chapter list (no duplicate listeners)
        dom.chapterList.addEventListener('click', function(e) {
            var btn = e.target.closest('.chapter-btn');
            if (!btn) return;
            var chapter = btn.dataset.chapter;
            selectChapter(chapter);
            // Only auto-send on chapter buttons with non-empty suggest
            var suggest = btn.dataset.suggest;
            if (suggest && chapter !== state.currentChapter) {
                dom.messageInput.value = suggest;
                dom.messageInput.dispatchEvent(new Event('input'));
                sendMessage(suggest);
            }
        });
    }

    function selectChapter(ch) {
        state.currentChapter = ch;
        $$('.chapter-btn', dom.chapterList).forEach(function(b) {
            b.classList.toggle('active', b.dataset.chapter === ch);
        });
        updateSuggestions(ch);
    }

    function updateSuggestions(chapter) {
        var s = chapterSuggestions[chapter] || chapterSuggestions.all;
        dom.suggestions.innerHTML = s.map(function(x) {
            return '<button class="suggestion-chip">' + x + '</button>';
        }).join('');
        $$('.suggestion-chip', dom.suggestions).forEach(function(chip) {
            chip.addEventListener('click', function() {
                var t = chip.textContent;
                dom.messageInput.value = t;
                dom.messageInput.dispatchEvent(new Event('input'));
                sendMessage(t);
            });
        });
    }

    /* -------- Chat -------- */
    function sendMessage(text) {
        if (state.isStreaming) return;
        if (!text.trim()) return;

        state.isStreaming = true;
        dom.sendBtn.disabled = true;
        dom.welcomeMessage.style.display = 'none';

        addMessage(text, 'user');
        var aiMsgEl = addMessage('', 'ai', true);
        scrollToBottom();
        dom.chatStatus.textContent = '\u601D\u8003\u4E2D...';

        state.abortController = new AbortController();

        fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message: text, session_id: state.sessionId || '', province: state.provinceLevel }),
            signal: state.abortController.signal
        })
        .then(async function(response) {
            if (!response.ok) throw new Error('\u670D\u52A1\u5668\u9519\u8BEF (' + response.status + ')');
            var reader = response.body.getReader();
            var decoder = new TextDecoder();
            var buf = '';
            var full = '';

            while (true) {
                var r = await reader.read();
                if (r.done) break;
                buf += decoder.decode(r.value, { stream: true });
                var lines = buf.split('\n');
                buf = lines.pop() || '';
                for (var i = 0; i < lines.length; i++) {
                    if (lines[i].indexOf('data: ') !== 0) continue;
                    try {
                        var d = JSON.parse(lines[i].slice(6).trim());
                        if (d.type === 'start' && d.session_id) state.sessionId = d.session_id;
                        else if (d.type === 'chunk' && d.content) {
                            full += d.content;
                            updateAIMessage(aiMsgEl, full);
                            scrollToBottom();
                        }
                    } catch (e) {}
                }
            }
            if (buf.indexOf('data: ') === 0) {
                try {
                    var d = JSON.parse(buf.slice(6).trim());
                    if (d.type === 'chunk' && d.content) {
                        full += d.content;
                        updateAIMessage(aiMsgEl, full);
                    }
                } catch (e) {}
            }
            dom.chatStatus.textContent = '\u5728\u7EBF';
        })
        .catch(function(err) {
            if (err.name === 'AbortError') showToast('\u5DF2\u505C\u6B62\u751F\u6210');
            else {
                console.error(err);
                var b = aiMsgEl.querySelector('.message-bubble');
                if (b) b.innerHTML = '<p style="color:var(--error);">\u26A0\uFE0F ' + escapeHtml(err.message) + '</p>';
                showToast(err.message);
            }
            dom.chatStatus.textContent = '\u5728\u7EBF';
        })
        .finally(function() {
            state.isStreaming = false;
            dom.sendBtn.disabled = false;
            dom.messageInput.focus();
            state.abortController = null;
        });
    }

    function addMessage(content, role, isStreaming) {
        isStreaming = isStreaming || false;
        var div = document.createElement('div');
        div.className = 'message ' + role;
        var avatar = role === 'user' ? '\u4F60' : '\uD83E\uDD16';
        var bc = content ? renderContent(content) : '<div class="typing-indicator"><span></span><span></span><span></span></div>';
        div.innerHTML = '<div class="message-avatar">' + avatar + '</div><div class="message-bubble">' + bc + '</div>';
        dom.messagesContainer.appendChild(div);
        return div;
    }

    function updateAIMessage(msgEl, content) {
        if (state.renderTimer) {
            // Streaming: throttle DOM updates to every 60ms
            state.pendingContent = content;
            return;
        }
        flushUpdate(msgEl, content);
        if (state.isStreaming) {
            state.renderTimer = setTimeout(function() {
                state.renderTimer = null;
                if (state.pendingContent !== null) {
                    var c = state.pendingContent;
                    state.pendingContent = null;
                    flushUpdate(msgEl, c, true);
                }
            }, 60);
        }
    }
    function flushUpdate(msgEl, content) {
        var bubble = msgEl.querySelector('.message-bubble');
        if (!bubble) return;
        var typing = bubble.querySelector('.typing-indicator');
        if (typing) typing.remove();
        bubble.innerHTML = renderContent(content);
        scrollToBottom();
    }

    function scrollToBottom() {
        if (state.isStreaming) return;  // 生成中不自动滚动
        if (state.userScrolled) return;
        requestAnimationFrame(function() {
            dom.messagesContainer.scrollTop = dom.messagesContainer.scrollHeight;
        });
    }

    /* -------- Province -------- */
    function loadProvinces() {
        fetch('/api/provinces')
            .then(function(r) { return r.json(); })
            .then(function(data) {
                state.provinces = data.provinces || [];
                var sel = dom.provinceSelect;
                sel.innerHTML = '<option value="">通用考纲</option>';
                state.provinces.forEach(function(p) {
                    var opt = document.createElement('option');
                    opt.value = p.id;
                    opt.textContent = p.name + (p.totalScore ? ' (' + p.totalScore + '分)' : '');
                    sel.appendChild(opt);
                });
                sel.addEventListener('change', function() {
                    loadLevelsForProvince(sel.value);
                });
            })
            .catch(function(e) { console.error('Failed to load provinces:', e); });
    }
    function loadLevelsForProvince(pid) {
        state.pendingProvince = pid;
        if (!pid) {
            applyProvinceSelection('');
            return;
        }
        // Check if this province has levels
        var provMeta = null;
        for (var i = 0; i < state.provinces.length; i++) {
            if (state.provinces[i].id === pid) { provMeta = state.provinces[i]; break; }
        }
        if (provMeta && provMeta.hasLevels) {
            fetch('/api/levels/' + pid)
                .then(function(r) { return r.json(); })
                .then(function(data) {
                    state.provinceLevels = data.levels || [];
                    var sel = dom.levelSelect;
                    if (state.provinceLevels.length > 1) {
                        sel.style.display = 'block';
                        sel.innerHTML = '';
                        state.provinceLevels.forEach(function(l) {
                            var opt = document.createElement('option');
                            opt.value = l.id;
                            opt.textContent = l.name + ' (' + (l.exam?.totalScore || '?') + '分)';
                            sel.appendChild(opt);
                        });
                        // Auto-select first level
                        sel.value = state.provinceLevels[0].id;
                        applyProvinceSelection(sel.value);
                        sel.addEventListener('change', function() {
                            applyProvinceSelection(sel.value);
                        });
                    } else if (state.provinceLevels.length === 1) {
                        sel.style.display = 'none';
                        applyProvinceSelection(state.provinceLevels[0].id);
                    }
                })
                .catch(function(e) {
                    console.error('Failed to load levels:', e);
                    applyProvinceSelection(pid);
                });
        } else {
            dom.levelSelect.style.display = 'none';
            applyProvinceSelection(pid);
        }
    }
    function applyProvinceSelection(levelOrPid) {
        state.provinceLevel = levelOrPid;
        state.sessionId = null;
        if (state.isStreaming) {
            if (state.abortController) state.abortController.abort();
            state.isStreaming = false;
            dom.sendBtn.disabled = false;
        }
        $$('.message', dom.messagesContainer).forEach(function(m) { m.remove(); });
        dom.welcomeMessage.style.display = 'block';
        updateChaptersForProvince(levelOrPid);
        var label = levelOrPid ? (dom.provinceSelect.options[dom.provinceSelect.selectedIndex]?.text || '') : '通用考纲';
        showToast('已切换到' + label);
    }
    // Keep onProvinceChange as alias
    function onProvinceChange(pid) { loadLevelsForProvince(pid); }
    function updateChaptersForProvince(pid) {
        var chapters = null;
        var nums = ['一','二','三','四','五','六','七','八','九','十'];
        // Check levels first (e.g., pid = "shandong_I")
        if (pid && state.provinceLevels.length > 0) {
            for (var i = 0; i < state.provinceLevels.length; i++) {
                if (state.provinceLevels[i].id === pid) {
                    chapters = state.provinceLevels[i].chapters;
                    break;
                }
            }
        }
        // Fall back to province chapters
        if (!chapters && pid) {
            for (var i = 0; i < state.provinces.length; i++) {
                if (state.provinces[i].id === pid && state.provinces[i].chapters) {
                    chapters = state.provinces[i].chapters;
                    break;
                }
            }
        }
        // Default 7 chapters
        if (!chapters) {
            chapters = [
                {id:1,name:'函数、极限与连续'},{id:2,name:'一元函数微分学'},{id:3,name:'一元函数积分学'},
                {id:4,name:'常微分方程'},{id:5,name:'向量与空间解析几何'},{id:6,name:'多元函数微积分学'},{id:7,name:'无穷级数'}
            ];
        }
        var html = '<button class="chapter-btn active" data-chapter="all" data-suggest=""><span class="chapter-num">📋</span><span class="chapter-name">全部 · 自由提问</span></button>';
        chapters.forEach(function(ch) {
            var num = nums[ch.id - 1] || ch.id;
            html += '<button class="chapter-btn" data-chapter="' + ch.id + '" data-suggest=""><span class="chapter-num">' + num + '</span><span class="chapter-name">' + ch.name + '</span></button>';
        });
        dom.chapterList.innerHTML = html;
        state.currentChapter = 'all';
        updateSuggestions('all');
    }
    /* -------- Reset -------- */
    function resetConversation() {
        if (state.isStreaming) {
            if (state.abortController) state.abortController.abort();
            state.isStreaming = false;
            dom.sendBtn.disabled = false;
        }
        fetch('/api/reset', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: state.sessionId || '', province: state.provinceLevel })
        }).catch(function() {});
        state.sessionId = null;
        $$('.message', dom.messagesContainer).forEach(function(m) { m.remove(); });
        dom.welcomeMessage.style.display = 'block';
        dom.messageInput.value = '';
        dom.messageInput.style.height = 'auto';
        dom.sendBtn.disabled = true;
        dom.messageInput.focus();
        showToast('\u5BF9\u8BDD\u5DF2\u91CD\u7F6E');
    }

    function handleInput() {
        var val = dom.messageInput.value.trim();
        dom.sendBtn.disabled = !val || state.isStreaming;
        dom.messageInput.style.height = 'auto';
        dom.messageInput.style.height = Math.min(dom.messageInput.scrollHeight, 120) + 'px';
    }

    function handleKeydown(e) {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            var val = dom.messageInput.value.trim();
            if (val && !state.isStreaming) {
                sendMessage(val);
                dom.messageInput.value = '';
                dom.messageInput.style.height = 'auto';
                dom.sendBtn.disabled = true;
            }
        }
    }

    function init() {
        cacheDom();
        setupChapterNav();
        loadProvinces();
        updateChaptersForProvince('');
        // Menu toggle (only once)
        dom.menuBtn.addEventListener('click', function() {
            dom.sidebar.classList.toggle('open');
            dom.sidebarBackdrop.classList.toggle('open');
        });
        dom.sidebarBackdrop.addEventListener('click', function() {
            dom.sidebar.classList.remove('open');
            dom.sidebarBackdrop.classList.remove('open');
        });
        dom.sendBtn.addEventListener('click', function() {
            var val = dom.messageInput.value.trim();
            if (val && !state.isStreaming) {
                sendMessage(val);
                dom.messageInput.value = '';
                dom.messageInput.style.height = 'auto';
                dom.sendBtn.disabled = true;
            }
        });
        dom.messageInput.addEventListener('input', handleInput);
        dom.messageInput.addEventListener('keydown', handleKeydown);
        dom.resetBtn.addEventListener('click', resetConversation);
        dom.messageInput.focus();
    }

    return { init: init };
})();

document.addEventListener('DOMContentLoaded', function() { App.init(); });
