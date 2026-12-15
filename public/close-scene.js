(function () {
    var SCENE = '' +
        '<svg viewBox="0 0 420 168" role="img" aria-label="A close filling in">' +
        '<g class="close-card">' +
        '<rect x="8" y="10" width="404" height="148" rx="18" fill="#ffffff"/>' +
        '<rect x="28" y="28" width="28" height="28" rx="9" fill="#166534"/>' +
        '<rect x="35" y="35" width="14" height="14" rx="4" fill="#d9f5e4"/>' +
        '<g class="close-row">' +
        '<rect x="68" y="32" width="220" height="16" rx="8" fill="#e8f6ee"/>' +
        '<rect class="close-fill" x="68" y="32" width="168" height="16" rx="8" fill="#166534"/>' +
        '</g>' +
        '<g class="close-row delay-2">' +
        '<rect x="68" y="62" width="220" height="16" rx="8" fill="#e8f6ee"/>' +
        '<rect class="close-fill" x="68" y="62" width="124" height="16" rx="8" fill="#166534"/>' +
        '</g>' +
        '<g class="close-row delay-3">' +
        '<rect x="68" y="92" width="220" height="16" rx="8" fill="#e8f6ee"/>' +
        '<rect class="close-fill" x="68" y="92" width="96" height="16" rx="8" fill="#166534"/>' +
        '</g>' +
        '<g class="close-ok">' +
        '<circle cx="352" cy="84" r="22" fill="#166534"/>' +
        '<path d="M342 84.5 l6 6 14-14" fill="none" stroke="#ffffff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>' +
        '</g>' +
        '</g>' +
        '</svg>';

    function mount(host) {
        if (!host || host.getAttribute('data-on') === '1') return;
        host.setAttribute('data-on', '1');
        host.innerHTML = SCENE;
    }

    window.opsCloseScene = mount;
})();
