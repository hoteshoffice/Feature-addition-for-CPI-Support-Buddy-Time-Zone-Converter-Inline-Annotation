// ─── Links UI module ──────────────────────────────────────────────────────────

const LinksUI = {

  renderExpertToolbar(hasSnapshot, hasCustomData) {
    const existing = document.getElementById('expertToolbar');
    if (existing) existing.remove();

    if (!isExpertMode()) return;

    const toolbar = document.createElement('div');
    toolbar.id = 'expertToolbar';

    const addDocBtn = document.createElement('button');
    addDocBtn.textContent = '+ Doc Section';
    addDocBtn.addEventListener('click', () => {
      const name = prompt('Section name:');
      if (!name || !name.trim()) return;
      const trimmed = name.trim();
      if (activeLinksData.some(s => s.section === trimmed)) {
        alert(`A section named "${trimmed}" already exists.`);
        return;
      }
      activeLinksData.push({ type: 'docSection', section: trimmed, items: [] });
      Storage.saveCustomData(activeLinksData);
      LinksUI.refreshLinksTab();
    });

    const addBtnBtn = document.createElement('button');
    addBtnBtn.textContent = '+ Btn Section';
    addBtnBtn.addEventListener('click', () => {
      const name = prompt('Section name:');
      if (!name || !name.trim()) return;
      const trimmed = name.trim();
      if (activeLinksData.some(s => s.section === trimmed)) {
        alert(`A section named "${trimmed}" already exists.`);
        return;
      }
      activeLinksData.push({ type: 'buttonSection', section: trimmed, items: [] });
      Storage.saveCustomData(activeLinksData);
      LinksUI.refreshLinksTab();
    });

    const restoreDefaultBtn = document.createElement('button');
    restoreDefaultBtn.textContent = 'Restore to default';
    if (!hasCustomData) restoreDefaultBtn.classList.add('btn-disabled');
    restoreDefaultBtn.addEventListener('click', () => {
      if (restoreDefaultBtn.classList.contains('btn-disabled')) return;
      if (!confirm('Restore to original built-in sections? All custom changes will be lost.')) return;
      if (!confirm('This will erase all your additions and reset the section order. Are you sure?')) return;
      chrome.storage.local.get([CUSTOM_DATA_KEY], (result) => {
        const snap = result[CUSTOM_DATA_KEY];
        chrome.storage.local.remove([CUSTOM_DATA_KEY, SECTIONS_ORDER_KEY, SECTIONS_STATE_KEY], () => {
          if (snap) chrome.storage.local.set({ [SNAPSHOT_KEY]: snap });
          activeLinksData = defaultLinksData.map(s => ({ ...s, items: [...s.items] }));
          LinksUI.refreshLinksTab();
        });
      });
    });

    const restoreCustomBtn = document.createElement('button');
    restoreCustomBtn.textContent = 'Restore to custom';
    if (!hasSnapshot) restoreCustomBtn.classList.add('btn-disabled');
    restoreCustomBtn.addEventListener('click', () => {
      if (restoreCustomBtn.classList.contains('btn-disabled')) return;
      chrome.storage.local.get([SNAPSHOT_KEY], (result) => {
        if (result[SNAPSHOT_KEY]) {
          activeLinksData = result[SNAPSHOT_KEY];
          Storage.saveCustomData(activeLinksData);
          LinksUI.refreshLinksTab();
        }
      });
    });

    const backupBtn = document.createElement('button');
    backupBtn.textContent = 'Backup';
    backupBtn.addEventListener('click', () => {
      const json = JSON.stringify(activeLinksData, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      a.href     = url;
      a.download = 'apim-links-backup.json';
      a.click();
      URL.revokeObjectURL(url);
    });

    const fileInput = document.createElement('input');
    fileInput.type   = 'file';
    fileInput.accept = '.json';
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', () => {
      const file = fileInput.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (e) => {
        let parsed;
        try { parsed = JSON.parse(e.target.result); } catch {
          alert('Invalid JSON file.'); return;
        }
        if (!Array.isArray(parsed)) {
          alert('Invalid backup file: expected an array.'); return;
        }
        const valid = parsed.every(s =>
          s && typeof s.section === 'string' &&
          (s.type === 'docSection' || s.type === 'buttonSection') &&
          Array.isArray(s.items) &&
          s.items.every(i =>
            i && typeof i.text === 'string' && typeof i.title === 'string' &&
            typeof i.link === 'string' && i.link.startsWith('https://') && i.link.length > 8
          )
        );
        if (!valid) {
          alert('Invalid backup file: sections are malformed.'); return;
        }
        if (!confirm(`Import ${parsed.length} section(s)? This will overwrite your current customisation.`)) return;
        activeLinksData = parsed;
        Storage.saveCustomData(activeLinksData);
        LinksUI.refreshLinksTab();
      };
      reader.readAsText(file);
      fileInput.value = '';
    });

    const restoreFileBtn = document.createElement('button');
    restoreFileBtn.textContent = 'Restore from file';
    restoreFileBtn.addEventListener('click', () => fileInput.click());

    const backupCollapse = document.createElement('details');
    backupCollapse.className = 'backup-collapse';

    const backupSummary = document.createElement('summary');
    backupSummary.textContent = 'Backup / Restore ▾';
    backupCollapse.appendChild(backupSummary);

    const backupGroup = document.createElement('div');
    backupGroup.className = 'backup-collapse-group';
    backupGroup.appendChild(restoreDefaultBtn);
    backupGroup.appendChild(restoreCustomBtn);
    backupGroup.appendChild(backupBtn);
    backupGroup.appendChild(fileInput);
    backupGroup.appendChild(restoreFileBtn);
    backupCollapse.appendChild(backupGroup);

    toolbar.appendChild(addDocBtn);
    toolbar.appendChild(addBtnBtn);
    toolbar.appendChild(backupCollapse);

    const linksContent = document.getElementById('linksContent');
    linksContent.parentNode.insertBefore(toolbar, linksContent);
  },

  refreshLinksTab() {
    chrome.storage.local.get([SECTIONS_STATE_KEY, CUSTOM_DATA_KEY, SNAPSHOT_KEY], (result) => {
      const hasSnapshot = !!result[SNAPSHOT_KEY];
      LinksUI.renderExpertToolbar(hasSnapshot, !!result[CUSTOM_DATA_KEY]);
      LinksUI.renderLinksTab(activeLinksData, result[SECTIONS_STATE_KEY] || {});
    });
  },

  // ── Helpers ───────────────────────────────────────────────────────────────

  promptAddEntry(sectionData) {
    if (sectionData.type === 'buttonSection') {
      let btnText;
      while (true) {
        btnText = prompt('Button Text (max 30 chars):');
        if (btnText === null) return null;
        if (!btnText.trim()) { alert('Button text cannot be empty.'); continue; }
        if (btnText.trim().length > 30) { alert('Button text must be 30 characters or fewer.'); continue; }
        break;
      }
      let link;
      while (true) {
        link = prompt('Link (https:// URL):');
        if (link === null) return null;
        if (!link.trim()) { alert('Link cannot be empty.'); continue; }
        const l = link.trim();
        if (!l.startsWith('https://') || l.length <= 8) { alert('Please enter a valid https:// URL.'); continue; }
        break;
      }
      return { text: btnText.trim(), title: btnText.trim(), link: link.trim() };
    } else {
      let displayText;
      while (true) {
        displayText = prompt('Display Text (max 50 chars):');
        if (displayText === null) return null;
        if (!displayText.trim()) { alert('Display text cannot be empty.'); continue; }
        if (displayText.trim().length > 50) { alert('Display text must be 50 characters or fewer.'); continue; }
        break;
      }
      let articleTitle;
      while (true) {
        articleTitle = prompt('Article Title (tooltip):');
        if (articleTitle === null) return null;
        if (!articleTitle.trim()) { alert('Article title cannot be empty.'); continue; }
        break;
      }
      let link;
      while (true) {
        link = prompt('Link (https:// URL):');
        if (link === null) return null;
        if (!link.trim()) { alert('Link cannot be empty.'); continue; }
        const l = link.trim();
        if (!l.startsWith('https://') || l.length <= 8) { alert('Please enter a valid https:// URL.'); continue; }
        break;
      }
      return { text: displayText.trim(), title: articleTitle.trim(), link: link.trim() };
    }
  },

  renderButtonItem(item, itemIdx, sectionIdx, expert) {
    const { text, link } = item;
    const btnWrapper = document.createElement('div');
    btnWrapper.style.display = 'flex';
    btnWrapper.style.alignItems = 'center';
    btnWrapper.style.gap = '4px';

    const btn = document.createElement('button');
    btn.className = 'links-open-btn';
    btn.textContent = text;
    btn.addEventListener('click', () => {
      ConverterUI.openURL(link);
      ConverterUI.flashBtn(btn, 'Opened', 'links-open-btn-opened');
    });
    btnWrapper.appendChild(btn);

    if (expert) {
      const delBtn = document.createElement('button');
      delBtn.className = 'item-delete-btn';
      delBtn.textContent = '×';
      delBtn.title = 'Remove this item';
      delBtn.addEventListener('click', () => {
        activeLinksData[sectionIdx].items.splice(itemIdx, 1);
        Storage.saveCustomData(activeLinksData);
        LinksUI.refreshLinksTab();
      });
      btnWrapper.appendChild(delBtn);
      return btnWrapper;
    }

    return btn;
  },

  renderDocItem(item, itemIdx, sectionIdx, expert) {
    const { text, title: itemTitle, link } = item;
    const row = document.createElement('div');
    row.className = 'links-row';

    const label = document.createElement('div');
    label.className = 'links-text';
    label.textContent = text;

    const copyBtn = document.createElement('button');
    copyBtn.className = 'actionBtn copyBtn';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(itemTitle + '\n' + link);
      ConverterUI.flashBtn(copyBtn, 'Copied', 'copied');
    });

    const openBtn = document.createElement('button');
    openBtn.className = 'actionBtn openBtn';
    openBtn.textContent = 'Open';
    openBtn.addEventListener('click', () => ConverterUI.openURL(link));

    row.appendChild(label);
    row.appendChild(copyBtn);
    row.appendChild(openBtn);

    if (expert) {
      const delBtn = document.createElement('button');
      delBtn.className = 'item-delete-btn';
      delBtn.textContent = '×';
      delBtn.title = 'Remove this item';
      delBtn.addEventListener('click', () => {
        activeLinksData[sectionIdx].items.splice(itemIdx, 1);
        Storage.saveCustomData(activeLinksData);
        LinksUI.refreshLinksTab();
      });
      row.appendChild(delBtn);
    }

    return row;
  },

  attachDragHandlers(sec, title, container, sectionName) {
    title.draggable = true;

    title.addEventListener('dragstart', (e) => {
      dragSrcSection = sec;
      dragDidMove    = false;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', sectionName);
      requestAnimationFrame(() => sec.classList.add('dnd-dragging'));
    });

    sec.addEventListener('dragover', (e) => {
      if (!dragSrcSection || dragSrcSection === sec) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      dragDidMove = true;
      container.querySelectorAll('.links-section.dnd-over').forEach(el => el.classList.remove('dnd-over'));
      sec.classList.add('dnd-over');
    });

    sec.addEventListener('dragleave', (e) => {
      if (!sec.contains(e.relatedTarget)) sec.classList.remove('dnd-over');
    });

    sec.addEventListener('drop', (e) => {
      e.preventDefault();
      if (!dragSrcSection || dragSrcSection === sec) return;
      // Query once and reuse
      const sections = [...container.querySelectorAll('.links-section')];
      const srcIdx   = sections.indexOf(dragSrcSection);
      const tgtIdx   = sections.indexOf(sec);
      if (srcIdx < tgtIdx) {
        container.insertBefore(dragSrcSection, sec.nextSibling);
      } else {
        container.insertBefore(dragSrcSection, sec);
      }
      sec.classList.remove('dnd-over');
      const newOrder = [...container.querySelectorAll('.links-section')]
        .map(el => el.querySelector('.links-section-title span').textContent);
      Storage.saveSectionOrder(newOrder);

      if (isExpertMode()) {
        const reordered = newOrder.map(name => activeLinksData.find(s => s.section === name)).filter(Boolean);
        activeLinksData = reordered;
        Storage.saveCustomData(activeLinksData);
      }
    });

    sec.addEventListener('dragend', () => {
      if (dragSrcSection) dragSrcSection.classList.remove('dnd-dragging');
      container.querySelectorAll('.links-section.dnd-over').forEach(el => el.classList.remove('dnd-over'));
      dragSrcSection = null;
      setTimeout(() => { dragDidMove = false; }, 0);
    });
  },

  attachCollapseHandler(title, chevron, group, sectionName, expert) {
    const collapseHandler = () => {
      if (dragDidMove) return;
      const collapsed = group.style.display === 'none';
      group.style.display = collapsed ? '' : 'none';
      chevron.textContent = collapsed ? '▾' : '▸';
      chrome.storage.local.get([SECTIONS_STATE_KEY], (result) => {
        const st = result[SECTIONS_STATE_KEY] || {};
        st[sectionName] = !collapsed;
        chrome.storage.local.set({ [SECTIONS_STATE_KEY]: st });
      });
    };

    if (expert) {
      chevron.addEventListener('click', collapseHandler);
      chevron.style.cursor = 'pointer';
      chevron.style.padding = '0 4px';
    } else {
      title.addEventListener('click', collapseHandler);
    }
  },

  renderLinksTab(data, collapseState) {
    const container = document.getElementById('linksContent');
    if (!container) return;
    container.innerHTML = '';

    const expert = isExpertMode();

    data.forEach(({ type, section, items }, sectionIdx) => {
      const sec = document.createElement('div');
      sec.className = 'links-section';

      const title = document.createElement('div');
      title.className = 'links-section-title' + (type === 'buttonSection' ? ' links-section-title--button' : '');
      if (expert) title.classList.add('links-section-title--expert');

      const titleText = document.createElement('span');
      titleText.textContent = section;
      if (expert) titleText.className = 'expert-title-text';

      const chevron = document.createElement('span');
      chevron.className = 'links-collapse-icon';

      title.appendChild(titleText);

      if (expert) {
        const addEntryBtn = document.createElement('button');
        addEntryBtn.className = 'expert-add-btn';
        addEntryBtn.textContent = '+ Entry';
        addEntryBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const sectionData = activeLinksData[sectionIdx];
          if (sectionData.items.length >= 6) {
            alert('This section already has 6 items (maximum).');
            return;
          }
          const newItem = LinksUI.promptAddEntry(sectionData);
          if (!newItem) return;
          sectionData.items.push(newItem);
          Storage.saveCustomData(activeLinksData);
          LinksUI.refreshLinksTab();
        });

        const removeBtn = document.createElement('button');
        removeBtn.className = 'expert-remove-btn';
        removeBtn.textContent = 'Remove';
        removeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          activeLinksData.splice(sectionIdx, 1);
          Storage.saveCustomData(activeLinksData);
          LinksUI.refreshLinksTab();
        });

        title.appendChild(addEntryBtn);
        title.appendChild(removeBtn);
      }

      title.appendChild(chevron);
      sec.appendChild(title);

      const group = document.createElement('div');
      group.className = type === 'buttonSection' ? 'links-btn-group' : 'links-group';

      const isCollapsed = collapseState?.[section] === true;
      group.style.display = isCollapsed ? 'none' : '';
      chevron.textContent = isCollapsed ? '▸' : '▾';

      items.forEach((item, itemIdx) => {
        if (type === 'buttonSection') {
          group.appendChild(LinksUI.renderButtonItem(item, itemIdx, sectionIdx, expert));
        } else {
          group.appendChild(LinksUI.renderDocItem(item, itemIdx, sectionIdx, expert));
        }
      });

      LinksUI.attachDragHandlers(sec, title, container, section);
      LinksUI.attachCollapseHandler(title, chevron, group, section, expert);

      sec.appendChild(group);
      container.appendChild(sec);
    });
  },

};
