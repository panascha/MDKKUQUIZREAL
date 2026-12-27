window.editChoiceCounter = 0;
window.editImageArray = [];
window.editImageIndex = 0;
window.explainImageArray = [];
window.explainImageIndex = 0;
window.choiceImagesData = {}; // Stores pending base64/blob for choice images
window.currentLibTarget = { type: 'main', rowId: null };

// ปลายทางโฟลเดอร์ของรูป (MD > Y[ปี] > [วิชา]) — ส่งไปกับ uploadImage เสมอ
// ถ้าไม่ส่ง backend จะรัน getQuestionRoutingInfo ซึ่งอ่านชีต Questions/Category/Structure ทั้งใบ "ต่อรูป" ใต้ admin lock
// ย่อรูปก่อนส่ง — ภาพจากมือถือ/สแกนมักกว้าง 3000-4000px ทำให้ base64 ใหญ่หลาย MB
// PDF/SVG ย่อไม่ได้ → คืนของเดิม; ถ้าย่อแล้วไม่เล็กลงก็คืนของเดิมเช่นกัน
// 1800/0.85 ตั้งสูงกว่าค่ามาตรฐานทั่วไป เพราะภาพเป็น histopath/imaging ที่รายละเอียดคือตัววินิจฉัย
window.IMG_MAX_WIDTH = 1800;
window.IMG_JPEG_QUALITY = 0.85;
window.IMG_BATCH_SIZE = 5;

window.compressImageBase64 = function (base64) {
    return new Promise(resolve => {
        if (typeof base64 !== 'string' || !base64.startsWith('data:image/') || base64.startsWith('data:image/svg')) {
            resolve(base64);
            return;
        }
        const img = new Image();
        img.onload = () => {
            try {
                const scale = Math.min(1, window.IMG_MAX_WIDTH / img.naturalWidth);
                if (scale === 1 && base64.length < 600000) { resolve(base64); return; }
                const canvas = document.createElement('canvas');
                canvas.width = Math.round(img.naturalWidth * scale);
                canvas.height = Math.round(img.naturalHeight * scale);
                const ctx = canvas.getContext('2d');
                // JPEG ไม่มี alpha — ถมขาวก่อน ไม่งั้นพื้นโปร่งของ PNG จะกลายเป็นดำ
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                const out = canvas.toDataURL('image/jpeg', window.IMG_JPEG_QUALITY);
                resolve(out.length < base64.length ? out : base64);
            } catch (e) {
                resolve(base64);
            }
        };
        img.onerror = () => resolve(base64);
        img.src = base64;
    });
};

// ส่งรูปเป็นชุดแทนการยิงทีละรูป; รูปใดรูปหนึ่งพัง = ทั้งการบันทึกล้มเหลว ให้ตัวเรียก rollback
window.uploadImagesInBatches = async function (items, qId, routeHints) {
    const urls = [];
    for (let i = 0; i < items.length; i += window.IMG_BATCH_SIZE) {
        const chunk = items.slice(i, i + window.IMG_BATCH_SIZE);
        const res = await window.sendWithRetry({
            action: 'uploadImagesBatch',
            sessionToken: window.EDIT_SESSION.sessionToken,
            images: chunk.map(it => ({
                base64: it.base64,
                questionId: qId,
                type: it.type,
                subject: routeHints.subject,
                year: routeHints.year
            }))
        });
        if (res.result !== 'success' || !Array.isArray(res.urls)) {
            throw new Error(res.message || 'อัปโหลดรูปภาพล้มเหลว');
        }
        res.urls.forEach((u, k) => {
            if (typeof u !== 'string' || !u) {
                throw new Error(`อัปโหลดรูปที่ ${i + k + 1} ล้มเหลว: ${(u && u.error) || 'ไม่ทราบสาเหตุ'}`);
            }
            urls.push(u);
        });
    }
    return urls;
};

window.getUploadRouteHints = function () {
    const subject = new URLSearchParams(window.location.search).get('subject') || '';
    if (!subject) return { subject: '', year: '' };
    const row = (window.APP.allSubjectsList || []).find(s => String(s.id) === String(subject));
    return { subject: subject.trim(), year: String((row && row.year) || '').trim() };
};

window.openEditModal = function (qOverride) {
    // Auth Guard: หากเซสชันยังไม่ถูกต้องหรือหมดอายุ ให้ตรวจสอบก่อน
    if (!window.ensureActiveSession()) return;

    // รองรับเปิดจากการ์ดผลค้นหา (ส่ง q มาโดยตรง) — ค่าเริ่มต้นคือข้อปัจจุบันในหน้าทำข้อสอบ
    const q = qOverride || window.APP.current_question;
    if (!q || !q.questionId) return;

    // Reset state variables
    window.editChoiceCounter = 0;
    window.editImageArray = [];
    window.editImageIndex = 0;
    window.explainImageArray = [];
    window.explainImageIndex = 0;
    window.choiceImagesData = {};

    $("#edit-q-id").val(q.questionId);
    $("#edit-q-id-display").text("ID: " + q.questionId);
    $("#edit-problem").val(q.problem || "");

    // 1. Categories UI Setup (Dropdowns)
    const currentCategories = Array.isArray(q.category) ? q.category : [q.category];
    window.renderCategoriesUI(currentCategories);

    // 2. Main Images Gallery Setup
    const imgStr = q.img || "";
    window.editImageArray = imgStr.split('///').map(u => u.trim()).filter(Boolean);
    window.syncEditImageGallery();

    // 3. Choices Setup (Redesigned Active Row Mode)
    const choices = (q.choices || "").split("///").map(s => s.trim()).filter(Boolean);
    $("#dynamic-choices-container").empty();
    choices.forEach(c => {
        window.addEditChoiceRow(c, c === q.answer);
    });
    if (choices.length === 0) {
        for (let i = 0; i < 4; i++) window.addEditChoiceRow("", i === 0);
    }

    // 4. Explanation & Media Setup
    const parsedExp = window.parseExplain(q.explain);
    $("#edit-explanation").val(parsedExp.text || "");
    window.renderExplainMediaUI(parsedExp.media || []);

    // 5. Reset default tab focus
    const tabBtnQuestion = document.getElementById('tab-btn-question');
    if (tabBtnQuestion) {
        window.switchEditModalTab(tabBtnQuestion, 't-question');
    }

    $("#quiz-edit-modal").css("display", "flex").hide().fadeIn(250);
};

window.closeEditModal = function () {
    $("#quiz-edit-modal").fadeOut(250);
};

// --- Tab Navigation Switcher ---

window.switchEditModalTab = function (btn, panelId) {
    $('#quiz-edit-modal .tab-btn').removeClass('active').attr('aria-selected', 'false');
    $('#quiz-edit-modal .tab-panel').removeClass('active');
    $(btn).addClass('active').attr('aria-selected', 'true');
    $('#quiz-edit-modal #' + panelId).addClass('active');
};

// --- Category Dropdowns Management ---

window.renderCategoriesUI = function (categoryArray) {
    const $container = $('#dynamic-categories-container').empty();
    const categories = Array.isArray(categoryArray) ? categoryArray : [categoryArray];

    const validCats = categories.filter(c => c && c !== '-' && c !== 'Uncategorized');
    if (validCats.length === 0) {
        window._renderNewCategoryRow();
    } else {
        // ส่งพารามิเตอร์เพื่อระบุว่าหมวดหมู่แรกสุด (index === 0) คือหมวดหมู่เริ่มต้น (Default)
        validCats.forEach((catId, index) => window._renderNewCategoryRow(catId, index === 0));
    }
    window.syncCategoriesToHiddenInput();
};

window._renderNewCategoryRow = function (selectedCategoryID = null, isDefault = false) {
    const $container = $('#dynamic-categories-container');
    const subjects = [...new Set(window.APP.globalStructure.category.map(c => c.subjectRef))].filter(Boolean).sort();

    let subjectOptions = `<option value="">-- เลือกวิชา --</option>`;
    subjects.forEach(s => {
        subjectOptions += `<option value="${window.escHtml(s)}">${s}</option>`;
    });

    let selectedSubject = '';
    let selectedGroup = '';

    if (selectedCategoryID) {
        const cleanID = String(selectedCategoryID).trim();
        const cat = window.APP.globalStructure.category.find(c => String(c.categoryId).trim() === cleanID);
        if (cat) {
            selectedSubject = cat.subjectRef;
            selectedGroup = cat.accordionGroup;
        }
    }

    const rowId = "category-row-" + Date.now() + Math.floor(Math.random() * 100);

    // แสดงปุ่มล็อค (Lock) แทนปุ่มลบสำหรับหมวดหมู่เริ่มต้น
    const actionBtn = isDefault
        ? `<button class="btn-icon btn-delete" type="button" disabled style="opacity: 0.55; cursor: not-allowed; background: #e2e8f0; color: #64748b;" title="หมวดหมู่เริ่มต้น (Default) ไม่สามารถแก้ไขหรือลบได้"><i class="fas fa-lock" aria-hidden="true"></i></button>`
        : `<button class="btn-icon btn-delete" type="button" onclick="window.removeCategoryRow(this)"><i class="fas fa-trash-alt" aria-hidden="true"></i></button>`;

    // ใส่พื้นหลังสีฟ้าพาสเทลเพื่อบ่งชี้ว่าเป็นหมวดหมู่เริ่มต้น
    const rowHtml = `
        <div class="cat-row ${isDefault ? 'default-cat-row' : ''}" id="${rowId}" style="${isDefault ? 'border-left: 4px solid #0284c7; background: #f0f9ff;' : ''}">
            <select class="field-input category-subject-select" onchange="window.updateGroupSelect(this)">
                ${subjectOptions}
            </select>
            <select class="field-input category-group-select" onchange="window.updateCategorySelect(this)" disabled>
                <option value="">-- กลุ่ม --</option>
            </select>
            <select class="field-input category-id-select" onchange="window.syncCategoriesToHiddenInput()" disabled>
                <option value="">-- หัวข้อ/Category --</option>
                ${(selectedCategoryID && !selectedSubject) ? `<option value="${window.escHtml(selectedCategoryID)}" selected>${selectedCategoryID}</option>` : ''}
            </select>
            ${actionBtn}
        </div>
    `;

    const $row = $(rowHtml);
    $container.append($row);

    if (selectedSubject) {
        $row.find('.category-subject-select').val(selectedSubject);
        window.updateGroupSelect($row.find('.category-subject-select')[0]);
        if (selectedGroup) {
            $row.find('.category-group-select').val(selectedGroup);
            window.updateCategorySelect($row.find('.category-group-select')[0]);
            if (selectedCategoryID) {
                $row.find('.category-id-select').val(selectedCategoryID);
            }
        }
    }

    // ล็อคอินพุตตัวเลือกทั้งหมดของหมวดหมู่เริ่มต้น
    if (isDefault) {
        $row.find('select').prop('disabled', true);
        // ตกแต่งพื้นหลังเพิ่มเติมในกรณีสกิน Dark Theme
        if (document.documentElement.getAttribute('data-theme') === 'dark') {
            $row.css({ 'background': '#0c1e35', 'border-left': '4px solid #38bdf8' });
        }
    }
};

window.addNewCategoryRow = function () {
    window._renderNewCategoryRow();
};

window.removeCategoryRow = function (btn) {
    $(btn).closest('.cat-row').remove();
    window.syncCategoriesToHiddenInput();
};

window.updateGroupSelect = function (selectElement) {
    const $subjectSelect = $(selectElement);
    const subjId = $subjectSelect.val();
    const $row = $subjectSelect.closest('.cat-row');
    const $groupSelect = $row.find('.category-group-select');
    const $catSelect = $row.find('.category-id-select');

    $groupSelect.empty().append('<option value="">-- กลุ่ม --</option>').prop('disabled', true);
    $catSelect.empty().append('<option value="">-- หัวข้อ/Category --</option>').prop('disabled', true);

    if (subjId) {
        const relatedCategory = window.APP.globalStructure.category.filter(t => t.subjectRef === subjId);
        const groups = [...new Set(relatedCategory.map(t => t.accordionGroup))].filter(Boolean).sort();
        groups.forEach(g => {
            $groupSelect.append(`<option value="${window.escHtml(g)}">${g}</option>`);
        });
        $groupSelect.prop('disabled', false);
    }
    window.syncCategoriesToHiddenInput();
};

window.updateCategorySelect = function (selectElement) {
    const $groupSelect = $(selectElement);
    const groupName = $groupSelect.val();
    const $row = $groupSelect.closest('.cat-row');
    const subjId = $row.find('.category-subject-select').val();
    const $categorySelect = $row.find('.category-id-select');

    $categorySelect.empty().append('<option value="">-- หัวข้อ/Category --</option>').prop('disabled', true);

    if (groupName && subjId) {
        const categories = window.APP.globalStructure.category.filter(t => t.subjectRef === subjId && t.accordionGroup === groupName);
        categories.sort((a, b) => a.categoryName.localeCompare(b.categoryName));
        categories.forEach(t => {
            $categorySelect.append(`<option value="${window.escHtml(t.categoryId)}">${t.categoryName} (${t.categoryId})</option>`);
        });
        $categorySelect.prop('disabled', false);
    }
    window.syncCategoriesToHiddenInput();
};

window.syncCategoriesToHiddenInput = function () {
    const categories = [];
    $('#dynamic-categories-container .category-id-select').each(function () {
        const val = $(this).val();
        if (val) categories.push(val);
    });
    $('#edit-category-hidden').val(JSON.stringify(categories));
};

// --- Choice Management (Rich Mode) ---

window.addEditChoiceRow = function (value = "", isAnswer = false) {
    window.editChoiceCounter++;
    const rowId = "edit-choice-row-" + window.editChoiceCounter;
    const isImagePendingPlaceholder = value === '[IMAGE_PENDING]';

    const rowHtml = `
        <div class="choice-row ${isAnswer ? 'correct' : ''}" id="${rowId}">
            <div class="letter-badge">A</div>
            <div class="radio-circle ${isAnswer ? 'active' : ''}" onclick="window.setChoiceCorrect('${rowId}')" role="radio" aria-checked="${isAnswer}" aria-label="ตั้งเป็นเฉลย" tabindex="0"></div>
            <input class="choice-input edit-choice-input" type="text" value="${isImagePendingPlaceholder ? '' : value.replace(/"/g, '&quot;')}" placeholder="ตัวเลือก…" oninput="window.syncChoicesToHiddenInput()">
            
            <div class="choice-actions">
                <button type="button" class="btn-xs teal" title="เลือกจากคลัง" onclick="window.openImageLibrary('choice', '${rowId}')"><i class="fas fa-images" aria-hidden="true"></i></button>
                <label class="btn-xs purple mb-0" style="cursor: pointer; display: flex; align-items: center; justify-content: center; margin: 0;" title="อัปโหลดรูป"><i class="fas fa-upload" aria-hidden="true"></i><input type="file" class="d-none" accept="image/*" onchange="window.handleChoiceImageSelect(this, '${rowId}')"></label>
                <button type="button" class="btn-xs red" onclick="window.removeEditChoiceRow('${rowId}')" title="ลบ" aria-label="ลบตัวเลือก"><i class="fas fa-trash-alt" aria-hidden="true"></i></button>
            </div>
            
            <!-- Choice Preview Sub-panel (hidden by default unless image/svg exists) -->
            <div class="choice-preview-box w-100" style="display: none; margin-top: 8px; text-align: center; background: var(--surface2); padding: 8px; border-radius: 6px; position: relative;">
                <img class="choice-preview-img" referrerpolicy="no-referrer" style="max-height: 100px; object-fit: contain; display: none;">
                <div class="choice-preview-svg" style="display: none; max-height: 100px; overflow: auto; background: white; padding: 6px;"></div>
                <button type="button" class="btn-xs red" style="margin: 6px auto 0; font-size: 11px; width: auto; padding: 0 10px;" onclick="window.removeChoiceMedia('${rowId}')">ล้างสื่อ</button>
            </div>
        </div>
    `;

    const $row = $(rowHtml);
    $("#dynamic-choices-container").append($row);

    // Bind Choice Selection Frame Hover Highlight
    $row.on('click', function (e) {
        $('.choice-row').removeClass('focus');
        $row.addClass('focus');
        if (!$(e.target).is('input') && !$(e.target).is('button') && !$(e.target).is('i') && !$(e.target).is('label')) {
            $row.find('.edit-choice-input').focus();
        }
    });

    window.renderEditChoicePreview($row.find('.edit-choice-input'));
    window.updateChoiceLetters();
};

window.updateChoiceLetters = function () {
    const letters = ["A", "B", "C", "D", "E", "F", "G", "H"];
    $('#dynamic-choices-container .choice-row').each(function (idx) {
        $(this).find('.letter-badge').text(letters[idx] || (idx + 1));
    });
};

window.setChoiceCorrect = function (rowId) {
    $('#dynamic-choices-container .choice-row').removeClass('correct');
    $('#dynamic-choices-container .radio-circle').removeClass('active').attr('aria-checked', 'false');

    const $targetRow = $('#' + rowId);
    $targetRow.addClass('correct');
    $targetRow.find('.radio-circle').addClass('active').attr('aria-checked', 'true');

    window.syncChoicesToHiddenInput();
};

window.renderEditChoicePreview = function ($input) {
    const val = $input.val().trim();
    const $row = $input.closest('.choice-row');
    const rowId = $row.attr('id');
    const $previewBox = $row.find('.choice-preview-box');
    const $img = $row.find('.choice-preview-img');
    const $svg = $row.find('.choice-preview-svg');

    $previewBox.hide(); $img.hide(); $svg.hide().empty();

    const imgEntry = window.choiceImagesData[rowId];
    if (imgEntry) {
        $input.hide();
        $img.attr('src', imgEntry.blob).show();
        $previewBox.show();
        return;
    }

    if (!val) { $input.show(); return; }

    if (val.startsWith('<svg')) {
        $input.show();
        $svg.html(window.cleanHtml(val)).show();
        $previewBox.show();
    } else if (val.includes('drive.google.com') || val.startsWith('http')) {
        $input.hide();
        $img.attr('src', window.transformUrl(val)).show();
        $previewBox.show();
    } else {
        $input.show();
    }
};

window.removeEditChoiceRow = function (rowId) {
    if (window.choiceImagesData[rowId]) {
        delete window.choiceImagesData[rowId];
    }
    $("#" + rowId).remove();
    window.updateChoiceLetters();
    window.syncChoicesToHiddenInput();
};

window.removeChoiceMedia = function (rowId) {
    const $row = $("#" + rowId);
    const $input = $row.find('.edit-choice-input');

    if (window.choiceImagesData[rowId]) {
        delete window.choiceImagesData[rowId];
    }
    $input.val('').show();
    window.renderEditChoicePreview($input);
    window.syncChoicesToHiddenInput();
};

window.handleChoiceImageSelect = function (input, rowId) {
    if (!input.files || input.files.length === 0) return;
    const file = input.files[0];
    const localUrl = URL.createObjectURL(file);

    window.getBase64(file).then(async base64 => {
        const compressed = await window.compressImage(base64, 800, 800);
        window.choiceImagesData[rowId] = { type: 'pending', data: compressed, blob: localUrl };
        const $input = $("#" + rowId).find('.edit-choice-input');
        $input.val('[IMAGE_PENDING]');
        window.renderEditChoicePreview($input);
        window.syncChoicesToHiddenInput();
    });
};

window.addNewChoiceRow = function () {
    window.addEditChoiceRow("");
    window.syncChoicesToHiddenInput();
};

window.syncChoicesToHiddenInput = function () {
    const choices = [];
    let correctAnswer = "";

    $('#dynamic-choices-container .choice-row').each(function () {
        const $input = $(this).find('.edit-choice-input');
        const textVal = $input.val().trim();
        const isChecked = $(this).hasClass('correct');

        if (textVal !== "") {
            choices.push(textVal);
            if (isChecked) correctAnswer = textVal;
        }
    });

    $('#edit-choices').val(choices.join('///'));
    $('#edit-answer').val(correctAnswer);
};

// --- Main Image Gallery ---

window.syncEditImageGallery = function () {
    const $container = $("#edit-image-gallery-container");
    const $img = $("#edit-gallery-img");
    const $svg = $("#edit-gallery-svg-render");
    const $counter = $("#edit-image-counter");

    if (window.editImageArray.length === 0) {
        $container.hide();
        return;
    }

    $container.show();
    const current = window.editImageArray[window.editImageIndex];

    $img.hide(); $svg.hide().empty();

    if (current.startsWith('<svg')) {
        $svg.html(window.cleanHtml(current)).show();
    } else {
        $img.attr('src', current.startsWith('data:') ? current : window.transformUrl(current)).show();
    }

    $counter.text(`${window.editImageIndex + 1} / ${window.editImageArray.length}`);
    window.syncImagesToHiddenInput();
};

window.removeCurrentImageFromGallery = function () {
    if (window.editImageArray.length === 0) return;
    window.editImageArray.splice(window.editImageIndex, 1);
    window.editImageIndex = Math.max(0, window.editImageIndex - 1);
    window.syncEditImageGallery();
};

window.handleMainImagesSelection = function (input) {
    if (!input.files || input.files.length === 0) return;
    const promises = [];
    for (let i = 0; i < input.files.length; i++) {
        promises.push(window.getBase64(input.files[i]));
    }
    Promise.all(promises).then(async base64Array => {
        const compressedArray = [];
        for (let b64 of base64Array) {
            const comp = await window.compressImage(b64, 800, 800);
            compressedArray.push(comp);
        }
        window.editImageArray = window.editImageArray.concat(compressedArray);
        window.editImageIndex = window.editImageArray.length - 1;
        window.syncEditImageGallery();
        input.value = '';
    });
};

window.syncImagesToHiddenInput = function () {
    const cleanImgs = window.editImageArray.map(u => u.trim()).filter(Boolean);
    $('#edit-img').val(cleanImgs.join('///'));
};

// --- Explanation Media Gallery ---

window.renderExplainMediaUI = function (mediaArray) {
    window.explainImageArray = (mediaArray || []).map(u => u.trim()).filter(Boolean);
    window.explainImageIndex = 0;
    window.syncExplainMediaGallery();
};

window.syncExplainMediaGallery = function () {
    const $container = $('#explain-media-gallery-container');
    const $img = $('#explain-gallery-img');
    const $svgRender = $('#explain-gallery-svg-render');
    const $pdfRender = $('#explain-gallery-pdf-render');
    const $counter = $('#explain-media-counter');

    if (window.explainImageArray.length === 0) {
        $container.hide();
        return;
    }

    $container.show();
    const current = window.explainImageArray[window.explainImageIndex];
    const type = window.getMediaType(current);

    $img.hide();
    $svgRender.hide().empty();
    $pdfRender.hide();

    if (type === 'pdf') {
        $('#explain-pdf-preview-link').attr('href', window.transformUrl(current));
        $pdfRender.show().css('display', 'flex');
    } else if (type === 'svg') {
        $svgRender.html(window.cleanHtml(current)).show();
    } else {
        $img.attr('src', current.startsWith('data:') ? current : window.transformUrl(current)).show();
    }

    $counter.text(`${window.explainImageIndex + 1} / ${window.explainImageArray.length}`);
    window.syncExplainMediaToHiddenInput();
};

window.removeCurrentExplainMediaFromGallery = function () {
    if (window.explainImageArray.length === 0) return;
    window.explainImageArray.splice(window.explainImageIndex, 1);
    window.explainImageIndex = Math.max(0, window.explainImageIndex - 1);
    window.syncExplainMediaGallery();
};

window.handleExplainMediaSelection = function (input) {
    if (!input.files || input.files.length === 0) return;
    (async () => {
        const compressedResults = [];
        for (let i = 0; i < input.files.length; i++) {
            const file = input.files[i];
            const base64 = await window.getBase64(file);
            if (file.type.includes('image/')) {
                const comp = await window.compressImage(base64, 800, 800);
                compressedResults.push(comp);
            } else if (file.type === 'application/pdf') {
                if (file.size > 10 * 1024 * 1024) {
                    Swal.fire('ข้อผิดพลาด', 'ขนาดเอกสาร PDF ต้องไม่เกิน 10MB', 'error');
                    continue;
                }
                compressedResults.push(base64);
            }
        }
        window.explainImageArray = window.explainImageArray.concat(compressedResults);
        window.explainImageIndex = window.explainImageArray.length - 1;
        window.syncExplainMediaGallery();
        input.value = '';
    })();
};

window.syncExplainMediaToHiddenInput = function () {
    const cleanMedia = window.explainImageArray.map(u => u.trim()).filter(Boolean);
    $('#edit-explain-media').val(cleanMedia.join('///'));
};

// --- Image Library Integration ---

window.openImageLibrary = function (targetType, rowId = null) {
    window.currentLibTarget = { type: targetType, rowId: rowId };
    const currentSubject = new URLSearchParams(window.location.search).get('subject') || '';
    $("#lib-subject-name").text(currentSubject);

    const libMap = {};
    window.APP.allQuestions.forEach(q => {
        const qSubj = window.getSubjectFromCategory(q.category);
        if (qSubj !== currentSubject) return;

        const catName = Array.isArray(q.category) ? q.category[0] : q.category;
        const extract = (str) => {
            if (!str) return;
            str.split('///').map(s => s.trim()).filter(Boolean).forEach(item => {
                if (item.includes('drive.google.com') || item.startsWith('<svg')) {
                    if (!libMap[catName]) libMap[catName] = new Set();
                    libMap[catName].add(item);
                }
            });
        };
        extract(q.img); extract(q.choices);
    });

    const $grid = $("#lib-grid-container").empty();
    Object.entries(libMap).forEach(([cat, items]) => {
        $grid.append(`<div style="grid-column: 1/-1; font-weight: bold; border-bottom: 1px solid #eee; padding: 5px 0; font-size: 0.95rem; margin-top: 10px;">${cat}</div>`);
        items.forEach(item => {
            let inner = item.startsWith('<svg') ? item : `<img src="${window.transformUrl(item)}" style="width:100%; height:100%; object-fit:contain;">`;
            const $item = $(`<div style="height: 160px; border: 1.5px solid #ddd; border-radius: 6px; cursor: pointer; background: white; padding: 5px; overflow: hidden; display: flex; align-items: center; justify-content: center;">${inner}</div>`);
            $item.on('click', () => window.selectFromLib(item));
            $grid.append($item);
        });
    });

    $("#quiz-image-library-modal").css("display", "flex").hide().fadeIn(200);
};

window.selectFromLib = function (content) {
    if (window.currentLibTarget.type === 'main') {
        if (!window.editImageArray.includes(content)) {
            window.editImageArray.push(content);
            window.editImageIndex = window.editImageArray.length - 1;
            window.syncEditImageGallery();
        }
    } else if (window.currentLibTarget.type === 'explain') {
        if (!window.explainImageArray.includes(content)) {
            window.explainImageArray.push(content);
            window.explainImageIndex = window.explainImageArray.length - 1;
            window.syncExplainMediaGallery();
        }
    } else {
        const $input = $("#" + window.currentLibTarget.rowId).find(".edit-choice-input");
        $input.val(content);
        window.renderEditChoicePreview($input);
        window.syncChoicesToHiddenInput();
    }
    $("#quiz-image-library-modal").fadeOut(200);
};

// --- Paste Handler ---

$(document).on('paste', function (e) {
    if (!$("#quiz-edit-modal").is(':visible')) return;

    let items = (e.clipboardData || e.originalEvent.clipboardData).items;
    let $targetInput = $(document.activeElement);
    let isChoice = $targetInput.hasClass('edit-choice-input');
    let $row = isChoice ? $targetInput.closest('.choice-row') : null;

    for (let index in items) {
        let item = items[index];
        if (item.kind === 'file' && item.type.includes('image/')) {
            e.preventDefault();
            let blob = item.getAsFile();
            const localUrl = URL.createObjectURL(blob);

            window.getBase64(blob).then(async base64 => {
                const compressed = await window.compressImage(base64, 800, 800);
                if (isChoice) {
                    const rowId = $row.attr('id');
                    window.choiceImagesData[rowId] = { type: 'pending', data: compressed, blob: localUrl };
                    $targetInput.val('[IMAGE_PENDING]');
                    window.renderEditChoicePreview($targetInput);
                    window.syncChoicesToHiddenInput();
                } else {
                    // ตรวจสอบว่าแอดมินกำลังใช้งานอยู่ในแท็บ "คำอธิบาย" (t-explanation) หรือไม่
                    if ($('#t-explanation').hasClass('active')) {
                        // เก็บภาพเข้าคลังสื่อประกอบคำอธิบาย
                        window.explainImageArray.push(compressed);
                        window.explainImageIndex = window.explainImageArray.length - 1;
                        window.syncExplainMediaGallery();
                    } else {
                        // เก็บภาพเข้าคลังรูปภาพประกอบโจทย์หลักตามเดิม
                        window.editImageArray.push(compressed);
                        window.editImageIndex = window.editImageArray.length - 1;
                        window.syncEditImageGallery();
                    }
                }
            });
        }
    }
});

window.getBase64 = (file) => new Promise((res, rej) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => res(reader.result);
    reader.onerror = e => rej(e);
});

// --- AI Assistant ---

window.askAIForEdit = async function () {
    if (!window.ensureActiveSession()) return;
    const prob = $("#edit-problem").val().trim();
    if (!prob) return Swal.fire("กรุณากรอกโจทย์", "", "warning");

    const $btn = $("#btn-ask-ai");
    $btn.prop('disabled', true).html('<i class="fas fa-spinner fa-spin"></i> AI Processing...');
    $("#ai-status-text").fadeIn();

    const choices = [];
    $("#dynamic-choices-container .edit-choice-input").each(function () {
        const txt = $(this).val();
        if (txt) choices.push(txt);
    });

    window.syncChoicesToHiddenInput();
    const answer = $('#edit-answer').val().trim();

    const payload = {
        action: 'askAIExpert',
        sessionToken: window.EDIT_SESSION.sessionToken,
        prompt: `คุณคืออาจารย์แพทย์ ช่วยเขียนคำอธิบายเฉลย (Explanation) สำหรับโจทย์แพทย์ข้อนี้
โจทย์: "${prob}"
ตัวเลือก: ${choices.map((c, i) => `${String.fromCharCode(65 + i)}. ${c}`).join(', ')}${answer ? `\nคำตอบที่ถูกต้อง: "${answer}"` : ''}

เขียนเป็นภาษาไทยผสมศัพท์การแพทย์ภาษาอังกฤษ ย่อหน้าเดียวต่อเนื่อง (ห้ามขึ้นบรรทัดใหม่/bullet) ยาว 4-6 ประโยค ไม่มีคำเกริ่นนำ ครอบคลุมตามลำดับนี้:
1. ชี้ diagnostic clues ในโจทย์ที่นำไปสู่คำตอบ${answer ? ` "${answer}"` : ''}
2. อธิบาย causal chain ของกลไก/พยาธิสรีรวิทยาแบบเหตุ-ผลต่อเนื่อง (A → B → C) ว่าทำไมแต่ละขั้นตอนจึงเกิดขึ้น
3. ชี้แจงว่าตัวเลือกอื่นที่ไม่ใช่คำตอบผิดเพราะอะไร (เช่น "ส่วนข้อ B ผิดเพราะ...")
4. ปิดท้ายด้วย Clinical pearl หรือ keyword สำคัญที่เกี่ยวข้อง

กรณีเฉลยถูกมากกว่า 1 ข้อ: หากโจทย์หรือเฉลยที่ให้มาระบุชัดว่าข้อนี้มีตัวเลือกที่ถูกต้องได้มากกว่า 1 ข้อ หรือเป็นข้อที่ให้คะแนนฟรี ให้ขึ้นต้นย่อหน้าด้วยแท็ก **[⚠️ หมายเหตุข้อสอบจริง]:** ชี้แจงสั้นๆ ว่าทำไมถูกได้ทั้งคู่ และทำไมระบบจึงตั้ง${answer ? ` "${answer}"` : 'ข้อที่เลือก'}เป็นเฉลยหลัก (เช่น First-line / Gold standard ตาม Guideline ปัจจุบัน) แล้วจึงอธิบายกลไกต่อในย่อหน้าเดียวกัน ห้ามอนุมานเงื่อนไขนี้เองถ้าไม่มีหลักฐานชัดเจน และห้ามใส่ /// ในข้อความหมายเหตุ`,
        images: window.editImageArray.filter(i => i.startsWith('http'))
    };

    try {
        const res = await window.sendWithRetry(payload);
        if (res.result === 'success') {
            if (!res.answer) {
                Swal.fire("AI ไม่ส่งคำตอบกลับมา", "Gemini อาจกรองเนื้อหาออก โปรดลองใหม่หรือปรับโจทย์", "warning");
            } else {
                $("#edit-explanation").val(res.answer);
                // Switch to explanation tab so user sees the result
                const tabBtn = document.getElementById('tab-btn-explanation');
                if (tabBtn) window.switchEditModalTab(tabBtn, 't-explanation');
            }
        } else {
            Swal.fire("เกิดข้อผิดพลาดจากระบบหลังบ้าน", res.message || "ไม่สามารถเขียนคำอธิบายได้ขณะนี้", "error");
        }
    } catch (e) {
        console.error(e);
        Swal.fire("ข้อผิดพลาด", "ไม่สามารถเชื่อมต่อกับระบบ AI ได้", "error");
    } finally {
        $btn.prop('disabled', false).html('<i class="fas fa-robot"></i> ใช้ AI ช่วยเขียน');
        $("#ai-status-text").hide();
    }
};

window.askAIForChoices = async function () {
    if (!window.ensureActiveSession()) return;
    const prob = $("#edit-problem").val().trim();
    if (!prob) return Swal.fire("กรุณากรอกโจทย์ก่อน", "", "warning");

    const maxChoices = Math.max(2, parseInt($('#ai-choice-count').val()) || 5);
    const $btn = $("#btn-ask-ai-choices");
    $btn.prop('disabled', true).html('<i class="fas fa-spinner fa-spin"></i> AI กำลังแต่งตัวเลือก...');

    const filledChoices = [];
    $("#dynamic-choices-container .edit-choice-input").each(function () {
        const txt = $(this).val().trim();
        if (txt && txt !== '[IMAGE_PENDING]') filledChoices.push(txt);
    });

    const needCount = Math.max(0, maxChoices - filledChoices.length);
    if (needCount === 0) {
        $btn.prop('disabled', false).html('<i class="fas fa-magic"></i> AI เติมตัวเลือก');
        return Swal.fire("ตัวเลือกครบแล้ว", `มีตัวเลือกครบ ${maxChoices} ข้อแล้ว เพิ่มจำนวนในช่อง "ครบ X ข้อ" หากต้องการมากกว่านี้`, "info");
    }

    const payload = {
        action: 'askAIExpert',
        sessionToken: window.EDIT_SESSION.sessionToken,
        prompt: `คุณคืออาจารย์แพทย์ ช่วยแต่งตัวเลือก (Distractors) เพิ่มอีก ${needCount} ตัวเลือก (รวมเป็น ${maxChoices} ตัวเลือก) สำหรับโจทย์ทางการแพทย์นี้: "${prob}"\nตัวเลือกที่มีอยู่แล้วคือ: ${filledChoices.join(', ')}\nโปรดส่งเฉพาะตัวเลือกใหม่ ${needCount} ข้อกลับมาในรูปแบบ JSON Array ของสตริงเท่านั้น (ไม่มีคำนำ คั่น หรือ markdown เช่น \`\`\`json) ตัวอย่างเช่น: ["ตัวเลือก 1", "ตัวเลือก 2"]`,
        images: window.editImageArray.filter(i => i.startsWith('http'))
    };

    try {
        const res = await window.sendWithRetry(payload);
        if (res.result === 'success') {
            if (!res.answer) {
                return Swal.fire("AI ไม่ส่งคำตอบกลับมา", "โปรดลองใหม่อีกครั้ง", "warning");
            }
            let aiChoices = [];
            try {
                const cleanJson = res.answer.replace(/```json|```/g, '').trim();
                aiChoices = JSON.parse(cleanJson);
            } catch (e) {
                aiChoices = res.answer.split('\n').map(s => s.replace(/^[-*\d\.\s]+/g, '').trim()).filter(Boolean);
            }
            aiChoices = aiChoices.slice(0, needCount);

            if (Array.isArray(aiChoices) && aiChoices.length > 0) {
                let aiIdx = 0;
                $("#dynamic-choices-container .choice-row").each(function () {
                    const $input = $(this).find('.edit-choice-input');
                    if ($input.val().trim() === '' && aiIdx < aiChoices.length) {
                        $input.val(aiChoices[aiIdx]);
                        window.renderEditChoicePreview($input);
                        aiIdx++;
                    }
                });
                while (aiIdx < aiChoices.length) {
                    window.addEditChoiceRow(aiChoices[aiIdx], false);
                    aiIdx++;
                }
                window.syncChoicesToHiddenInput();
                Swal.fire({
                    icon: 'success',
                    title: 'เติมตัวเลือกสำเร็จ',
                    timer: 1500,
                    showConfirmButton: false
                });
            } else {
                Swal.fire("ไม่สามารถแปลงข้อมูลตัวเลือกได้", "รูปแบบคำตอบจาก AI ไม่ถูกต้อง", "warning");
            }
        } else {
            Swal.fire("เกิดข้อผิดพลาดจากระบบหลังบ้าน", res.message || "ไม่สามารถแต่งตัวเลือกได้ขณะนี้", "error");
        }
    } catch (err) {
        console.error(err);
        Swal.fire("เกิดข้อผิดพลาด", "ไม่สามารถเชื่อมต่อกับระบบ AI ได้ขณะนี้", "error");
    } finally {
        $btn.prop('disabled', false).html('<i class="fas fa-magic"></i> ให้ AI ช่วยเติมตัวเลือก');
    }
};

// --- Save Action ---

window.saveEditChanges = async function () {
    if (!window.ensureActiveSession()) return;
    const qId = $("#edit-q-id").val();
    const problem = $("#edit-problem").val().trim();
    const explainText = $("#edit-explanation").val().trim();
    const categories = JSON.parse($("#edit-category-hidden").val() || "[]");

    if (categories.length === 0) {
        return Swal.fire("แจ้งเตือน", "กรุณาระบุหัวข้อวิชาอย่างน้อย 1หัวข้อ", "warning");
    }

    // --- STEP 1: สร้าง Snapshot ข้อมูลก่อนปิดหน้าต่าง เพื่อส่งไปประมวลผลเบื้องหลัง (Memory Isolation) ---
    const mainImgsSnapshot = [...window.editImageArray];
    const explainMediaSnapshot = [...window.explainImageArray];
    const rowElements = $("#dynamic-choices-container .choice-row");

    const choicesBlueprint = [];
    const choicesOptimisticList = [];
    let answerOptimistic = "";

    for (let i = 0; i < rowElements.length; i++) {
        const $row = $(rowElements[i]);
        const rowId = $row.attr('id');
        const isCorrect = $row.hasClass('correct');
        const textVal = $row.find('.edit-choice-input').val().trim();
        const pendingUpload = window.choiceImagesData[rowId];

        // สำหรับหน้าจอแบบรวดเร็ว (Optimistic UI): ดึง blob หรือ base64 ท้องถิ่นขึ้นแสดงทันทีโดยไม่ต้องรอ Drive URL
        const localImgUrl = pendingUpload ? (pendingUpload.blob || pendingUpload.data) : textVal;

        choicesBlueprint.push({
            rowId,
            isCorrect,
            originalVal: textVal,
            pendingUpload: pendingUpload ? pendingUpload.data : null
        });

        if (localImgUrl && localImgUrl !== "") {
            choicesOptimisticList.push(localImgUrl);
            if (isCorrect) answerOptimistic = localImgUrl;
        }
    }

    // --- STEP 2: Optimistic UI Update (แสดงผลลัพธ์แก้ไขล่าสุดบนหน้าจอนิสิตทันทีระดับมิลลิวินาที) ---
    // เก็บค่าเดิมไว้ก่อนทับ เผื่อบันทึกเบื้องหลังล้มเหลวจะได้ย้อนกลับ ไม่ค้างข้อมูลปลอมบนหน้าจอ
    const preEditQ = window.APP.allQuestions.find(q => q.questionId === qId);
    const preEditSnapshot = preEditQ ? {
        problem: preEditQ.problem,
        explain: preEditQ.explain,
        category: preEditQ.category,
        img: preEditQ.img,
        choices: preEditQ.choices,
        answer: preEditQ.answer
    } : null;

    window.applyQuestionPatchLocally(qId, {
        problem: problem,
        explain: window.serializeExplain(explainText, explainMediaSnapshot),
        category: categories,
        img: mainImgsSnapshot.join('///'),
        choices: choicesOptimisticList.join('///'),
        answer: answerOptimistic
    });

    // สั่งวาดหน้าจอแสดงข้อสอบ, ประวัติ และระบบค้นหาใหม่ทันที
    window.showQuestion(false);
    window.showSubmission($('#submission-filter').val());
    if ($('#search-input').val().trim() !== '' && $('#search-input').val().trim() !== '""') {
        window.performSearch();
    }

    // ปิดหน้าต่าง Modal เพื่อให้ทำข้อสอบต่อได้ทันที
    window.closeEditModal();

    // คำนวณจำนวนไฟล์ภาพทั้งหมดที่กำลังจะถูกซิงค์ในระบบเบื้องหลัง
    const pendingUploadCount = choicesBlueprint.filter(c => c.pendingUpload).length +
        mainImgsSnapshot.filter(img => img.startsWith('data:')).length +
        explainMediaSnapshot.filter(img => img.startsWith('data:')).length;

    window.bgToast.fire({
        icon: "info",
        title: pendingUploadCount > 0 ? `กำลังอัปโหลดรูปภาพเบื้องหลัง (${pendingUploadCount} ไฟล์)...` : "กำลังเชื่อมโยงฐานข้อมูลเบื้องหลัง...",
        timer: 3000
    });

    // --- STEP 3: ทำงานเบื้องหลัง (Background Thread Async Task) ---
    const formImages = window.choiceImagesData; // openEditModal สร้าง object ใหม่ทุกครั้ง ⇒ ยังเป็นตัวเดิม = ฟอร์มยังไม่ถูกวาดทับ
    let savedToServer = false, asked = false, res = null;
    (async () => {
        try {
            const routeHints = window.getUploadRouteHints();

            // 3.1 รวมไฟล์ที่รออัปโหลดทั้งหมด (ตัวเลือก + โจทย์ + คำอธิบาย) ย่อขนาด แล้วส่งเป็นชุดครั้งเดียว
            // เดิมยิงทีละไฟล์เรียงแถว — แก้ข้อที่มี 6 รูปต้องรอ 6 รอบ round-trip
            const pendingUploads = [];
            choicesBlueprint.forEach(c => {
                if (c.pendingUpload) pendingUploads.push({ base64: c.pendingUpload, type: 'Choice' });
            });
            mainImgsSnapshot.forEach(img => {
                if (img.startsWith('data:')) pendingUploads.push({ base64: img, type: 'Main' });
            });
            explainMediaSnapshot.forEach(m => {
                if (m.startsWith('data:')) pendingUploads.push({ base64: m, type: 'Explain' });
            });

            let uploadedUrls = [];
            if (pendingUploads.length > 0) {
                for (const item of pendingUploads) {
                    item.base64 = await window.compressImageBase64(item.base64);
                }
                uploadedUrls = await window.uploadImagesInBatches(pendingUploads, qId, routeHints);
            }

            let urlCursor = 0;

            const finalChoices = [];
            let finalAnswer = "";
            for (const choice of choicesBlueprint) {
                const val = choice.pendingUpload ? uploadedUrls[urlCursor++] : choice.originalVal;
                if (val && val !== "") {
                    finalChoices.push(val);
                    if (choice.isCorrect) finalAnswer = val;
                }
            }

            const finalMainImgs = mainImgsSnapshot.map(img =>
                img.startsWith('data:') ? uploadedUrls[urlCursor++] : img
            );

            const finalExplainMedia = explainMediaSnapshot.map(m =>
                m.startsWith('data:') ? uploadedUrls[urlCursor++] : m
            );

            const serializedExplain = window.serializeExplain(explainText, finalExplainMedia);

            // 3.4 ส่งชุดคำสั่งอัปเดตข้อมูลทั้งหมดลงฐานแผ่นงาน Google Sheets
            asked = true;
            res = await window.sendWithRetry({
                action: 'editQuestion',
                sessionToken: window.EDIT_SESSION.sessionToken,
                data: {
                    id: qId,
                    problem: problem,
                    explain: serializedExplain,
                    category: categories,
                    img: finalMainImgs.join('///'),
                    choices: finalChoices.join('///'),
                    answer: finalAnswer
                }
            });

            if (res.result === "success") {
                savedToServer = true;
                // ซิงค์บันทึก URL จริงของฝั่งเซิร์ฟเวอร์ทับข้อมูลจำลองในเครื่องเพื่อความถูกต้องถาวร
                window.applyQuestionPatchLocally(qId, {
                    explain: serializedExplain,
                    img: finalMainImgs.join('///'),
                    choices: finalChoices.join('///'),
                    answer: finalAnswer
                });

                await window.syncQuestionsToCache();

                // ข้อสอบที่ถูกแก้ไข: cache ถูกเขียนค่าใหม่แล้ว ⇒ sync รอบหน้าจะเห็น old===new และไม่บันทึก ต้องบันทึกที่นี่เอง
                // ล้ม = แค่ไม่มีประวัติ ห้ามทำการบันทึกข้อสอบพัง
                const savedQ = window.APP.allQuestions.find(q => q.questionId === qId);
                if (preEditSnapshot && savedQ && typeof window.recordQuestionUpdates === 'function') {
                    try {
                        await window.recordQuestionUpdates([{ old: preEditSnapshot, new: savedQ }],
                            new URLSearchParams(window.location.search).get('subject') || '');
                    } catch (e) { console.warn('[QuestionUpdates] record (own edit) failed:', e); }
                }

                // เดิม updateQuestionSet() ทำสามอย่างนี้ให้ตอนท้าย — เลิกเรียกแล้วต้องทำเอง ไม่งั้นพฤติกรรมเดิมหาย
                // (ไม่ต้อง saveProgressToCache เพราะ session state เก็บแค่ questionId/state/select ซึ่งการแก้เนื้อหาข้อไม่ได้เปลี่ยน)
                window.APP.score = window.APP.currentQuestions.filter(q => q.state && q.select === q.answer).length;
                $('#score').text(`${window.APP.score}/${window.APP.currentQuestions.length}`);
                window.updateSelectedCategoryStatus();
                if (window.APP.currentQuestions.length > 0) window.preloadQuizImages(window.APP.currentQuestions);

                // วาดการแสดงผลใหม่อีกครั้งอย่างเงียบๆ (Silent Re-render) ด้วยข้อมูล URL สมบูรณ์
                window.showQuestion(false);
                window.showSubmission($('#submission-filter').val());

                window.bgToast.fire({
                    icon: "success",
                    title: `บันทึกและเชื่อมโยงข้อสอบ ${qId} สำเร็จ!`,
                    timer: 2000
                });
            } else {
                throw new Error(res.message || 'บันทึกไม่สำเร็จ');
            }
        } catch (err) {
            console.error("Background sync failed for question:", qId, err);
            // ย้อนข้อมูลกลับเฉพาะกรณีที่ยังไม่ได้บันทึกขึ้นเซิร์ฟเวอร์ — ถ้าเซิร์ฟเวอร์รับไปแล้วแต่มาพังตอนซิงค์ทีหลัง
            // การย้อนกลับจะทำให้ข้อมูลในเครื่องต่างจากของจริงบนเซิร์ฟเวอร์
            if (savedToServer) {
                window.bgToast.fire({
                    icon: "warning",
                    title: `บันทึกข้อสอบ ${qId} แล้ว แต่อัปเดตหน้าจอไม่ครบ`,
                    text: err.message,
                    timer: 6000
                });
                return;
            }
            if (preEditSnapshot) {
                window.applyQuestionPatchLocally(qId, preEditSnapshot);
                window.showQuestion(false);
                window.showSubmission($('#submission-filter').val());
            }

            // ส่งไปแล้วแต่ไม่ได้คำตอบ: GAS อาจเขียนเสร็จแล้ว response หาย
            const unsure = asked && !res;
            const expired = !window.EDIT_SESSION.isLoggedIn; // sendWithRetry ออกจากระบบให้เมื่อเซิร์ฟเวอร์บอกว่าหมดอายุ
            Swal.fire({
                icon: 'error',
                title: (unsure ? 'ไม่แน่ใจว่าบันทึกแล้วหรือยัง: ข้อ ' : 'ยังไม่ได้บันทึกข้อ ') + qId,
                text: expired
                    ? 'เข้าสู่ระบบหมดอายุ กดบันทึกอีกครั้งเพื่อล็อกอินใหม่'
                    : (unsure ? 'เซิร์ฟเวอร์ไม่ตอบกลับ กดบันทึกซ้ำได้: ' : '') + err.message,
                // didDestroy ทำงานแม้กล่องถูก toast อื่นแทนที่ (didClose ไม่ทำงาน) / setTimeout รอให้กล่องเดิมหลุดจาก DOM ก่อนถาม isDialogOpen (.then มาเร็วไป)
                didDestroy: () => setTimeout(() => {
                    // ฟอร์มที่ปิดไปยังอยู่ใน DOM พร้อมสิ่งที่พิมพ์ เปิดกลับมาได้ถ้ายังไม่ได้เปิดข้ออื่นทับ
                    if (window.choiceImagesData !== formImages || window.isDialogOpen()) return;
                    $('#quiz-edit-modal').css('display', 'flex').hide().fadeIn(250);
                    window.markDialogUnsaved(document.getElementById('quiz-edit-modal'));
                }, 0)
            });
        }
    })();
};

// --- UI Bindings ---

$(function () {
    $(document).on('click', '#btn-edit-current-q', () => window.openEditModal());
    $(document).on('input', '.edit-choice-input', function () { window.renderEditChoicePreview($(this)); });

    $("#edit-prev-img").on('click', function () {
        if (window.editImageArray.length > 1) {
            window.editImageIndex = (window.editImageIndex - 1 + window.editImageArray.length) % window.editImageArray.length;
            window.syncEditImageGallery();
        }
    });
    $("#edit-next-img").on('click', function () {
        if (window.editImageArray.length > 1) {
            window.editImageIndex = (window.editImageIndex + 1) % window.editImageArray.length;
            window.syncEditImageGallery();
        }
    });

    $("#prev-explain-media-btn").on('click', function () {
        if (window.explainImageArray.length > 1) {
            window.explainImageIndex = (window.explainImageIndex - 1 + window.explainImageArray.length) % window.explainImageArray.length;
            window.syncExplainMediaGallery();
        }
    });
    $("#next-explain-media-btn").on('click', function () {
        if (window.explainImageArray.length > 1) {
            window.explainImageIndex = (window.explainImageIndex + 1) % window.explainImageArray.length;
            window.syncExplainMediaGallery();
        }
    });
});