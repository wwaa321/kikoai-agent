/* ============================================================
 * Kiko 工作台 UI Demo · 公共脚本
 * 内容：主题机制（初始化 / 切换 / 记忆）+ 侧栏导航选中态
 * 用法：各 demo 页在页面私有脚本之前引入
 *   <script src="kiko-base.js"></script>
 * ============================================================ */
(function () {

  // ============ 深色模式：初始化 + 切换 + 记忆 ============
  var rootEl = document.documentElement;

  function setTheme(t) {
    rootEl.setAttribute('data-theme', t);
    try { localStorage.setItem('kiko-theme', t); } catch (e) {}
  }

  var savedTheme = null;
  try { savedTheme = localStorage.getItem('kiko-theme'); } catch (e) {}
  if (!savedTheme) {
    savedTheme = (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }
  setTheme(savedTheme);

  var themeToggle = document.querySelector('.theme-toggle');
  if (themeToggle) {
    themeToggle.addEventListener('click', function () {
      setTheme(rootEl.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
    });
  }

  // ============ 侧栏导航选中态切换 ============
  document.querySelectorAll('.nav-item').forEach(function (item) {
    item.addEventListener('click', function () {
      var group = item.closest('.nav-group') || item.closest('.sidebar-foot');
      if (!group) return;
      group.querySelectorAll('.nav-item').forEach(function (i) { i.classList.remove('active'); });
      item.classList.add('active');
    });
  });

})();
