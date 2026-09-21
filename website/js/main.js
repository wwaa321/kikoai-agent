/* ============================================
   KikoAI Plus Official Website - Main JS
   ============================================ */

(function () {
  'use strict';

  // --- Navbar Scroll Effect ---
  var navbar = document.getElementById('navbar');
  var lastScrollY = 0;

  function handleNavbarScroll() {
    var scrollY = window.scrollY || window.pageYOffset;
    if (scrollY > 50) {
      navbar.classList.add('scrolled');
    } else {
      navbar.classList.remove('scrolled');
    }
    lastScrollY = scrollY;
  }

  window.addEventListener('scroll', handleNavbarScroll, { passive: true });

  // --- Mobile Menu Toggle ---
  var navToggle = document.getElementById('navToggle');
  var mobileMenu = document.getElementById('mobileMenu');
  var isMenuOpen = false;

  function toggleMobileMenu() {
    isMenuOpen = !isMenuOpen;
    if (isMenuOpen) {
      mobileMenu.classList.add('active');
      navToggle.children[0].style.transform = 'rotate(45deg) translate(5px, 5px)';
      navToggle.children[1].style.opacity = '0';
      navToggle.children[2].style.transform = 'rotate(-45deg) translate(5px, -5px)';
      document.body.style.overflow = 'hidden';
    } else {
      mobileMenu.classList.remove('active');
      navToggle.children[0].style.transform = '';
      navToggle.children[1].style.opacity = '';
      navToggle.children[2].style.transform = '';
      document.body.style.overflow = '';
    }
  }

  navToggle.addEventListener('click', toggleMobileMenu);

  // Close mobile menu when clicking a link
  var mobileLinks = mobileMenu.querySelectorAll('a');
  mobileLinks.forEach(function (link) {
    link.addEventListener('click', function () {
      if (isMenuOpen) {
        toggleMobileMenu();
      }
    });
  });

  // --- Scroll Reveal Animation ---
  var revealElements = document.querySelectorAll('.reveal');

  function checkReveal() {
    var windowHeight = window.innerHeight;
    revealElements.forEach(function (el) {
      var rect = el.getBoundingClientRect();
      var revealPoint = windowHeight * 0.85;
      if (rect.top < revealPoint && rect.bottom > 0) {
        el.classList.add('visible');
      }
    });
  }

  window.addEventListener('scroll', checkReveal, { passive: true });
  window.addEventListener('resize', checkReveal, { passive: true });

  // Initial check
  checkReveal();

  // --- Hero Kaomoji Animation ---
  var heroKaomoji = document.getElementById('heroKaomoji');
  var kaomojiFrames = [
    '( \u2022\u1d17\u2022 )',
    '( \u2022\u203f\u2022 )',
    '( -\u1d17\u2022 )',
    '( \u2022\u1d17\u2022 )',
  ];
  var kaomojiIndex = 0;

  function animateHeroKaomoji() {
    if (!heroKaomoji) return;
    kaomojiIndex = (kaomojiIndex + 1) % kaomojiFrames.length;
    heroKaomoji.style.opacity = '0.6';
    setTimeout(function () {
      heroKaomoji.textContent = kaomojiFrames[kaomojiIndex];
      heroKaomoji.style.opacity = '1';
    }, 150);
  }

  setInterval(animateHeroKaomoji, 2500);

  // --- Expression Scene Switcher ---
  var exprExpressionArea = document.getElementById('exprExpressionArea');
  var exprKaomoji = document.getElementById('exprKaomoji');
  var exprChatMessages = document.getElementById('exprChatMessages');
  var exprProgress = document.getElementById('exprProgress');
  var exprProgressText = document.getElementById('exprProgressText');
  var exprCtrlBtns = document.querySelectorAll('.expr-ctrl-btn');

  /* 场景数据：每个场景对应不同的颜文字、动画和对话内容 */
  var exprScenes = {
    idle: {
      kaomoji: '( \u2022\u1d17\u2022 )',
      anim: 'anim-breathe',
      progressText: null,
      messages: [
        { type: 'user', text: '帮我整理一下关于"分布式系统"的笔记' },
        { type: 'ai', text: '好的！我来帮你搜索和整理相关笔记，稍等一下~' },
        { type: 'system', icon: '\uD83D\uDD0D', text: '正在搜索笔记...' },
      ],
    },
    thinking: {
      kaomoji: '( \u2022\u2a19\u2022 )',
      anim: 'anim-pulse',
      progressText: '正在分析笔记内容...',
      messages: [
        { type: 'user', text: '这篇笔记的核心论点是什么？' },
        { type: 'ai', text: '让我仔细分析一下这篇笔记的结构和论点...' },
        { type: 'system', icon: '\uD83E\uDDE0', text: '正在分析笔记内容...' },
        { type: 'system', icon: '\uD83D\uDD0D', text: '检索相关引用...' },
      ],
    },
    happy: {
      kaomoji: '( \u2267\u1d17\u2266 )',
      anim: 'anim-breathe',
      progressText: null,
      messages: [
        { type: 'user', text: '帮我汇总这周的学习笔记' },
        { type: 'ai', text: '搞定啦！我已经帮你整理好了 12 篇笔记的摘要，还自动生成了思维导图哦~' },
        { type: 'system', icon: '\u2705', text: '已创建摘要笔记' },
        { type: 'system', icon: '\uD83D\uDCCB', text: '已生成思维导图' },
      ],
    },
    confused: {
      kaomoji: '( \u2022-\u2022 )?',
      anim: 'anim-shake',
      progressText: '等待用户补充信息...',
      messages: [
        { type: 'user', text: '把那个东西整理一下' },
        { type: 'ai', text: '呃..."那个东西"是指哪篇笔记呀？能说得更具体一些吗？' },
        { type: 'system', icon: '\u2753', text: '指令不够明确，等待补充' },
      ],
    },
    embarrassed: {
      kaomoji: '( \u02d8\u2022\u25bd\u2022\u02d8 )',
      anim: 'anim-shake',
      progressText: '搜索出错，正在重试...',
      messages: [
        { type: 'user', text: '帮我搜索关于量子计算的笔记' },
        { type: 'ai', text: '抱歉...搜索的时候出了点小问题，让我重新试一下！' },
        { type: 'system', icon: '\u26A0\uFE0F', text: '搜索超时，正在重试...' },
      ],
    },
  };

  /* 切换场景 */
  function switchExprScene(sceneName) {
    var scene = exprScenes[sceneName];
    if (!scene) return;

    /* 更新表情区域动画 */
    if (exprExpressionArea) {
      exprExpressionArea.className = 'expr-expression-area';
      void exprExpressionArea.offsetWidth; /* 触发重排以重启动画 */
      exprExpressionArea.classList.add(scene.anim);
    }

    /* 更新颜文字 */
    if (exprKaomoji) {
      exprKaomoji.textContent = scene.kaomoji;
    }

    /* 更新进度指示器 */
    if (exprProgress) {
      if (scene.progressText) {
        exprProgress.classList.add('visible');
        if (exprProgressText) exprProgressText.textContent = scene.progressText;
      } else {
        exprProgress.classList.remove('visible');
      }
    }

    /* 更新对话内容 */
    if (exprChatMessages) {
      exprChatMessages.innerHTML = '';
      scene.messages.forEach(function (msg) {
        var msgEl = document.createElement('div');
        if (msg.type === 'user') {
          msgEl.className = 'expr-ai-card expr-user-card';
          msgEl.innerHTML = '<div class="expr-card-content"><div class="expr-markdown-body">' + msg.text + '</div></div>';
        } else if (msg.type === 'ai') {
          msgEl.className = 'expr-ai-card';
          msgEl.innerHTML = '<div class="expr-card-content"><div class="expr-markdown-body">' + msg.text + '</div></div><div class="expr-card-tools"><div class="expr-tool-btn">Save to Current</div><div class="expr-tool-btn">Save as New</div></div>';
        } else if (msg.type === 'system') {
          msgEl.className = 'expr-ai-card expr-system-card';
          msgEl.innerHTML = '<div class="expr-card-content"><div class="expr-markdown-body"><span class="expr-tool-icon">' + (msg.icon || '') + '</span> ' + msg.text + '</div></div>';
        }
        exprChatMessages.appendChild(msgEl);
      });
    }

    /* 更新按钮激活状态 */
    exprCtrlBtns.forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-scene') === sceneName);
    });
  }

  /* 绑定按钮事件 */
  exprCtrlBtns.forEach(function (btn) {
    btn.addEventListener('click', function () {
      var scene = this.getAttribute('data-scene');
      if (scene) switchExprScene(scene);
    });
  });

  // --- Smooth Scroll for Anchor Links ---
  var anchorLinks = document.querySelectorAll('a[href^="#"]');

  anchorLinks.forEach(function (link) {
    link.addEventListener('click', function (e) {
      var href = this.getAttribute('href');
      if (href === '#') return;

      var target = document.querySelector(href);
      if (target) {
        e.preventDefault();
        var offsetTop = target.getBoundingClientRect().top + window.pageYOffset - 80;
        window.scrollTo({
          top: offsetTop,
          behavior: 'smooth',
        });

        // Close mobile menu if open
        if (isMenuOpen) {
          toggleMobileMenu();
        }
      }
    });
  });

  // --- Agent Demo Step Animation ---
  var demoSteps = document.querySelectorAll('.demo-step');
  var demoAnimated = false;

  function animateDemoSteps() {
    if (demoAnimated) return;
    var demoEl = document.querySelector('.feature-demo');
    if (!demoEl) return;

    var rect = demoEl.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.8 && rect.bottom > 0) {
      demoAnimated = true;
      demoSteps.forEach(function (step, index) {
        step.style.opacity = '0';
        step.style.transform = 'translateX(-10px)';
        step.style.transition = 'all 0.4s ease';

        setTimeout(function () {
          step.style.opacity = '1';
          step.style.transform = 'translateX(0)';
        }, 300 + index * 400);
      });
    }
  }

  window.addEventListener('scroll', animateDemoSteps, { passive: true });

  // --- KB Flow Step Animation ---
  var kbSteps = document.querySelectorAll('.kb-step');
  var kbAnimated = false;

  function animateKbSteps() {
    if (kbAnimated) return;
    var kbFlow = document.querySelector('.kb-flow');
    if (!kbFlow) return;

    var rect = kbFlow.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.8 && rect.bottom > 0) {
      kbAnimated = true;
      kbSteps.forEach(function (step, index) {
        step.style.opacity = '0';
        step.style.transform = 'translateY(20px)';
        step.style.transition = 'all 0.5s ease';

        setTimeout(function () {
          step.style.opacity = '1';
          step.style.transform = 'translateY(0)';
        }, 200 + index * 200);
      });
    }
  }

  window.addEventListener('scroll', animateKbSteps, { passive: true });

  // --- Parallax Glow Effect on Hero ---
  var heroGlow1 = document.querySelector('.hero-glow-1');
  var heroGlow2 = document.querySelector('.hero-glow-2');

  function handleMouseMove(e) {
    if (!heroGlow1 || !heroGlow2) return;
    if (window.innerWidth < 768) return;

    var x = (e.clientX / window.innerWidth - 0.5) * 30;
    var y = (e.clientY / window.innerHeight - 0.5) * 30;

    heroGlow1.style.transform = 'translate(' + x + 'px, ' + y + 'px)';
    heroGlow2.style.transform = 'translate(' + (-x) + 'px, ' + (-y) + 'px)';
  }

  document.addEventListener('mousemove', handleMouseMove, { passive: true });

  // --- Active Nav Link Highlight ---
  var sections = document.querySelectorAll('section[id]');
  var navLinks = document.querySelectorAll('.nav-links a[href^="#"]');

  function highlightNavLink() {
    var scrollY = window.scrollY + 100;

    sections.forEach(function (section) {
      var sectionTop = section.offsetTop;
      var sectionHeight = section.offsetHeight;
      var sectionId = section.getAttribute('id');

      if (scrollY >= sectionTop && scrollY < sectionTop + sectionHeight) {
        navLinks.forEach(function (link) {
          link.style.color = '';
          if (link.getAttribute('href') === '#' + sectionId) {
            link.style.color = 'var(--accent)';
          }
        });
      }
    });
  }

  window.addEventListener('scroll', highlightNavLink, { passive: true });

})();
