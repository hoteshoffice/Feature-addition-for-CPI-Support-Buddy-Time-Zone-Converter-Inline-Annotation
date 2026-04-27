const ToolsUI = (() => {
  const LINKS = [
    ['sslLabsBtn',       'https://www.ssllabs.com/ssltest/analyze.html'],
    ['subnetMaskBtn',    'https://tools.iplocation.net/subnet-calculator'],
    ['ipLocationBtn',    'https://www.iplocation.net/'],
    ['sapCertBtn',       'https://getcerts.wdf.global.corp.sap/pgwy/request/sapnetca_base64.html'],
    ['requestCatcherBtn','https://requestcatcher.com/'],
    ['httpBinBtn',       'https://httpbin.org/status/500'],
    ['jwtSapBtn',        'https://pages.github.tools.sap/tools/jwt/'],
    ['jwtPublicBtn',     'https://www.jwt.io/'],
    ['base64Btn',        'https://www.base64decode.org/'],
    ['epochBtn',         'https://www.epochconverter.com/'],
    ['xsdToXmlBtn',      'https://www.liquid-technologies.com/online-xsd-to-xml-converter'],
    ['xmlToXsdBtn',      'https://www.liquid-technologies.com/online-xml-to-xsd-converter'],
    ['xmlValidatorBtn',  'https://codebeautify.org/xmlvalidator'],
    ['asciiTableBtn',    'https://www.asciitable.com/'],
    ['jsonToYamlBtn',    'https://www.bairesdev.com/tools/json2yaml/'],
    ['csvToJsonBtn',     'https://csvjson.com/csv2json'],
  ];

  function init() {
    document.getElementById('openLogViewerBtn').addEventListener('click', function () {
      chrome.tabs.create({ url: chrome.runtime.getURL('logviewer.html'), active: ConverterUI.openInForeground() });
      ConverterUI.flashBtn(this, 'Opened', 'kba-btn-opened');
    });

    LINKS.forEach(([id, url]) => {
      document.getElementById(id).addEventListener('click', function () {
        ConverterUI.openURL(url);
        ConverterUI.flashBtn(this, 'Opened', 'kba-btn-opened');
      });
    });

    document.getElementById('opensslBtn').addEventListener('click', function () {
      const cmd = 'openssl s_client -connect <hostname>:<port> -showcerts';
      navigator.clipboard.writeText(cmd).then(() => {
        ConverterUI.flashBtn(this, 'Copied!', 'kba-btn-opened');
      });
    });

    // Auto-flip tooltips upward unless there isn't enough room above the button
    document.querySelectorAll('[data-tooltip]:not([data-tooltip-down])').forEach(btn => {
      btn.addEventListener('mouseenter', () => {
        const rect = btn.getBoundingClientRect();
        if (rect.top < 80) {
          btn.classList.add('tooltip-down');
        }
      });
      btn.addEventListener('mouseleave', () => {
        btn.classList.remove('tooltip-down');
      });
    });
  }

  return { init };
})();
