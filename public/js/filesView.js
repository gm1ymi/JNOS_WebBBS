'use strict';

window.JnosFilesView = (function () {
    const { apiFetch, escapeHtml, formatBytes, showToast } = window.JnosApi;

    const tbody = document.getElementById('files-tbody');
    const refreshBtn = document.getElementById('btn-refresh-files');
    const openUploadBtn = document.getElementById('btn-open-upload');

    const uploadModal = document.getElementById('upload-modal');
    const uploadForm = document.getElementById('upload-form');
    const uploadFilename = document.getElementById('upload-filename');
    const uploadContent = document.getElementById('upload-content');
    const submitUploadBtn = document.getElementById('btn-submit-upload');

    let loaded = false;

    function renderFiles(files) {
        tbody.innerHTML = '';
        if (!files || files.length === 0) {
            tbody.innerHTML = '<tr><td colspan="5" class="muted">No files found in JNOS public directory.</td></tr>';
            return;
        }

        for (const f of files) {
            const tr = document.createElement('tr');
            const encoded = encodeURIComponent(f.name);
            tr.innerHTML = `
                <td class="mono" style="font-weight:600;">${escapeHtml(f.name)}${f.isDir ? '/' : ''}</td>
                <td class="mono muted" style="font-size:12px;">${f.isDir ? '&lt;DIR&gt;' : escapeHtml(formatBytes(f.size))}</td>
                <td class="mono muted" style="font-size:12px;">${escapeHtml(f.modified || '-')}</td>
                <td style="font-size:12px;">${escapeHtml(f.description || '')}</td>
                <td class="text-right">
                    ${
                        f.isDir
                            ? '<span class="muted" style="font-size:11.5px;">Directory</span>'
                            : `<a class="btn btn-sm" style="text-decoration:none;display:inline-block;" href="/api/bbs/files/${encoded}">Text (D)</a>
                               <a class="btn btn-sm" style="text-decoration:none;display:inline-block;margin-left:4px;" href="/api/bbs/files/${encoded}?binary=1">Bin (DU)</a>`
                    }
                </td>
            `;
            tbody.appendChild(tr);
        }
    }

    async function loadFiles() {
        tbody.innerHTML = '<tr><td colspan="5" class="muted">Listing JNOS file area via W command...</td></tr>';
        try {
            const data = await apiFetch('/api/bbs/files');
            loaded = true;
            renderFiles(data.files || []);
        } catch (err) {
            tbody.innerHTML = `<tr><td colspan="5" class="muted">${escapeHtml(err.message)}</td></tr>`;
            showToast(err.message, { error: true });
        }
    }

    function onActivate() {
        if (!loaded) loadFiles();
    }

    function init() {
        refreshBtn.addEventListener('click', loadFiles);

        openUploadBtn.addEventListener('click', () => {
            uploadFilename.value = '';
            uploadContent.value = '';
            uploadModal.classList.remove('hidden');
            uploadFilename.focus();
        });

        document.getElementById('btn-close-upload').addEventListener('click', () => uploadModal.classList.add('hidden'));
        document.getElementById('btn-cancel-upload').addEventListener('click', () => uploadModal.classList.add('hidden'));

        uploadForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            submitUploadBtn.disabled = true;
            submitUploadBtn.textContent = 'Uploading...';
            try {
                const res = await apiFetch('/api/bbs/files', {
                    method: 'POST',
                    body: {
                        filename: uploadFilename.value.trim(),
                        content: uploadContent.value
                    }
                });
                uploadModal.classList.add('hidden');
                showToast(res.response || `Uploaded ${res.filename}`);
                await loadFiles();
            } catch (err) {
                showToast(err.message, { error: true });
            } finally {
                submitUploadBtn.disabled = false;
                submitUploadBtn.textContent = 'Upload';
            }
        });
    }

    return {
        init,
        onActivate,
        loadFiles
    };
})();
