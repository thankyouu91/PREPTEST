/* =============================================================================
   Bilingual VI / EN for the whole platform.

   Vietnamese is the default. The HTML is authored in clean English (the project
   builds in English first), and this runtime swaps English → Vietnamese at load
   time by matching whole text nodes against a dictionary. Anything not in the
   dictionary stays English, so coverage can grow page by page without breaking
   what is already there.

   Why match text nodes instead of tagging every element with a key: the pages
   are plain HTML across ~30 files, much of it rendered by JS at runtime. A
   MutationObserver re-runs the swap on anything added after load, so dynamically
   built menus, modals and cards get translated too - without touching the code
   that renders them.

   Loaded early in <head> (like the theme boot) so the language and a no-flash
   guard are set before the body paints. CSP-safe: one same-origin script, no
   inline anything.
   ============================================================================= */
(function () {
  'use strict';
  var KEY = 'prep.lang';

  var lang = (function () {
    try {
      var p = new URLSearchParams(location.search).get('lang');
      if (p === 'en' || p === 'vi') { localStorage.setItem(KEY, p); return p; }
      var s = localStorage.getItem(KEY);
      if (s === 'en' || s === 'vi') return s;
    } catch (e) {}
    return 'vi';                      // Vietnamese by default
  })();

  document.documentElement.setAttribute('lang', lang);
  /* Hide the body until the swap has run, but ONLY when we are actually going to
     translate - otherwise an English reader would see a needless blank flash. The
     class is removed on DOMContentLoaded (always fires) and by a safety timeout,
     so a failure to translate can never leave the page hidden. */
  if (lang === 'vi') {
    document.documentElement.classList.add('i18n-hide');
    setTimeout(function () { document.documentElement.classList.remove('i18n-hide'); }, 1600);
  }

  /* English source phrase -> Vietnamese. Keys are the exact trimmed text. */
  var VI = {
    /* The exam screen */
    'We cannot hear you. Check your microphone.': 'Chưa nghe thấy tiếng bạn. Hãy kiểm tra micro.',
    'We heard nothing in that recording. Check your microphone, then record again.': 'Bản ghi vừa rồi không có tiếng. Hãy kiểm tra micro rồi ghi âm lại.',
    'Speak now': 'Trả lời bằng giọng nói',
    'Think about your answer': 'Suy nghĩ câu trả lời',
    'Read and remember': 'Đọc và ghi nhớ',
    'Write it in your own words': 'Viết lại bằng lời của bạn',
    'Play': 'Phát',
    'Record': 'Ghi âm',
    'Stop': 'Dừng',
    'Upload again': 'Gửi lại',
    'Next item': 'Câu tiếp theo',
    'Finish this part': 'Kết thúc phần này',
    'Start this part': 'Bắt đầu phần này',
    'Finished': 'Đã xong',
    'Item': 'Câu',
    'Passage': 'Đoạn',
    'Your answer': 'Câu trả lời',
    'Loading…': 'Đang tải…',
    'Playing…': 'Đang phát…',
    'This recording has already been played.': 'Bài nghe này đã phát rồi, không phát lại được.',
    'The recording did not load. Press Play again.': 'Chưa tải được bài nghe. Bấm Phát lần nữa.',
    'No sound came out. Check your speakers, then press Play again.': 'Không phát được âm thanh. Kiểm tra loa hoặc tai nghe rồi bấm Phát lần nữa.',
    'Press Record, then speak': 'Bấm Ghi âm rồi nói',
    'Recording…': 'Đang ghi âm…',
    'Recording saved': 'Đã lưu bản ghi',
    'Uploading…': 'Đang gửi…',
    'Not recorded': 'Chưa ghi âm',
    'Could not upload the recording': 'Chưa gửi được bản ghi',
    'Already recording another item': 'Đang ghi âm một câu khác',
    'This browser cannot record': 'Trình duyệt này không ghi âm được. Hãy dùng Chrome, Edge hoặc Safari bản mới.',
    'This page has not been given microphone access': 'Trang chưa được phép dùng micro. Bấm biểu tượng ổ khoá cạnh địa chỉ web để cho phép, rồi bấm Ghi âm lại.',
    'I am ready to speak': 'Tôi sẵn sàng nói',
    'Questions about this passage': 'Các câu hỏi của đoạn này',
    'items, one after another. Each has its own recording.': 'câu, làm lần lượt từng câu. Mỗi câu ghi âm riêng.',
    'Press Play to listen.': 'Bấm Phát để nghe.',
    'Read the situation. You have': 'Đọc tình huống. Bạn có',
    'seconds to think.': 'giây để suy nghĩ.',
    'Press Record and speak, up to': 'Bấm Ghi âm rồi nói, tối đa',
    'seconds.': 'giây.',
    'Press Stop when you finish, then go to the next item.': 'Nói xong thì bấm Dừng, rồi sang câu tiếp theo.',
    'Pressing start begins the clock. When it runs out this part closes, and it cannot be reopened.': 'Bấm bắt đầu là tính giờ. Hết giờ phần này sẽ đóng và không mở lại được.',
    'One passage at a time. You get': 'Mỗi lần một đoạn. Bạn có',
    'seconds to read it, then it disappears and you have': 'giây để đọc, sau đó đoạn văn biến mất và bạn có',
    'seconds to rewrite it.': 'giây để viết lại.',
    'The passage disappears when the time runs out. You cannot get it back.': 'Hết giờ đoạn văn sẽ biến mất và không xem lại được.',
    'Include all the details you can - this is not a summary.': 'Viết càng đủ chi tiết càng tốt, đây không phải bài tóm tắt.',
    'Time is up for this part': 'Đã hết giờ phần này',
    'Saving…': 'Đang lưu…',
    'Saved': 'Đã lưu',
    'Not saved': 'Chưa lưu được',
    'Run a test session from one screen.': 'Tổ chức buổi thi trên một màn hình.',
    'Follow each sitting and its result': 'Theo dõi từng bài làm và kết quả',
    'For the people who administer the content and the students.': 'Dành cho người quản lý đề thi và thí sinh.',
    'Five failures in a row locks the account for 15 minutes. Every administrative action is recorded in the audit log.': 'Sai 5 lần liên tiếp thì tài khoản bị khoá 15 phút. Mọi thao tác quản trị đều được ghi vào nhật ký.',
    'Code from your authenticator': 'Mã trong ứng dụng xác thực',
    'Six digits, or one of your recovery codes.': 'Sáu chữ số, hoặc một mã khôi phục.',
    'Enter the code from your authenticator.': 'Nhập mã trong ứng dụng xác thực.',
    'Generate papers from the question bank': 'Tạo đề từ ngân hàng câu hỏi',
    'Issue codes in batches, class by class': 'Cấp mã theo lô, từng lớp một',
    /* ---- Nav / chrome / shared ---- */
    'Sign in': 'Đăng nhập',
    'Sign up': 'Đăng ký',
    'Platform': 'Nền tảng',
    'Support': 'Hỗ trợ',

    /* ---- Hero ---- */
    'ready': 'sẵn sàng',
    'Listening': 'Nghe',
    'Reading': 'Đọc',
    'Writing': 'Viết',
    'Speaking': 'Nói',

    /* ---- Bộ tài liệu (PDF) ----
       Ruột hai bản PDF vốn đã là tiếng Việt cho cả hai ngôn ngữ giao diện: đó là
       học liệu cho người học Việt Nam, không phải chữ của giao diện. Ở đây chỉ
       dịch phần vỏ quanh nó. */
    'Versant Professional English Test': 'Bài thi tiếng Anh chuyên nghiệp Versant',

    /* ---- Pricing ---- */
    'month': 'tháng',
    'months': 'tháng',
    /* Ba trang pháp lý đã có thật, nên nhãn "(đang soạn)" cũ bị bỏ hẳn thay vì
       giữ lại: một chuỗi không còn trang nào dùng chỉ chờ ngày bị chép lại nhầm.
       Riêng "Privacy" trước đây chưa từng có bản dịch, nên bản tiếng Việt của
       trang đích vẫn hiện chữ Anh — thêm luôn ở đây. */
    'Security': 'Bảo mật',
    /* ---- Khung admin ---- */
    'Admin area': 'Khu quản trị',
    'Admin navigation': 'Điều hướng quản trị',
    'Navigation': 'Điều hướng',
    'Reports': 'Báo cáo',
    'Test System': 'Hệ thống đề thi',
    'Codes': 'Mã kích hoạt',
    'Administration': 'Quản trị',
    'Dark mode': 'Chế độ tối',
    'Light mode': 'Chế độ sáng',
    'Toggle dark mode': 'Bật/tắt chế độ tối',
    'Your profile': 'Hồ sơ của bạn',
    'Display name': 'Tên hiển thị',
    'Save': 'Lưu',
    'Change password': 'Đổi mật khẩu',
    'Sign out': 'Đăng xuất',
    'Owner': 'Chủ sở hữu',
    'Editor': 'Biên tập',
    'Current password': 'Mật khẩu hiện tại',
    'New password': 'Mật khẩu mới',
    'Update password': 'Cập nhật mật khẩu',
    'Cancel': 'Hủy',
    'Close': 'Đóng',
    'Confirm': 'Xác nhận',
    'Try again': 'Thử lại',
    'The data could not be loaded': 'Không tải được dữ liệu',

    /* ---- Báo cáo ---- */
    'Content': 'Nội dung',
    'Registered': 'Đã đăng ký',
    'Exam': 'Kỳ thi',
    'Published': 'Đã xuất bản',
    'Questions': 'Câu hỏi',
    'Audit log': 'Nhật ký',
    /* Ô của hộp thoại "Add a part" vốn chưa được dịch — nay hộp thoại này là chỗ
       soạn cả câu hỏi, để nửa Anh nửa Việt thì khó đọc hẳn. */
    'Add a part': 'Thêm một phần',
    'Part name': 'Tên phần',
    'Skill': 'Kỹ năng',
    'Duration (minutes)': 'Thời lượng (phút)',
    'Blueprint part': 'Phần theo cấu trúc đề',
    'With a part attached, a later reshuffle draws only from that part.':
      'Gắn phần rồi thì lần bốc lại sau chỉ lấy câu trong đúng phần đó.',
    'Redraw': 'Bốc lại',
    'Write items': 'Soạn câu hỏi',
    'Choose items': 'Chọn từ ngân hàng',
    'Add a question': 'Thêm một câu',
    'Question text': 'Nội dung câu hỏi',
    'Marked by the AI examiner, so it takes no answer key.':
      'Do giám khảo AI chấm, nên không cần đáp án.',
    'Answer key — write color|colour to accept either':
      'Đáp án — viết color|colour để chấp nhận cả hai cách viết',
    'Remove this question': 'Xóa câu này',
    'Attach MP3': 'Đính kèm MP3',
    /* Part G's two slots. The first means something different there — it is the
       passage the group shares, not the item's own sound. */
    'Attach passage': 'Đính kèm bài nghe',
    'Attach spoken question': 'Đính kèm câu hỏi đọc thành tiếng',
    'no file': 'chưa có file',
    'Item type': 'Dạng câu hỏi',
    'Answer key': 'Đáp án',
    /* Ba cấp quản trị (block: phân quyền). Nhãn của CHÍNH ba cấp đến từ
       server/roles.js theo cặp {en, vi} — cố ý không lặp lại ở đây, vì hai bản
       sao của "ba cấp tên là gì" sẽ lệch nhau trong vòng một tháng. Dưới đây chỉ
       là chữ tĩnh của màn hình. */
    'Administrators': 'Tài khoản quản trị',
    'New administrator': 'Thêm tài khoản quản trị',
    'What each level may do': 'Mỗi cấp làm được gì',
    'Your level': 'Cấp của bạn',
    'Username': 'Tên đăng nhập',
    'Display name': 'Tên hiển thị',
    'Level': 'Cấp',
    'First password': 'Mật khẩu ban đầu',
    'Create the account': 'Tạo tài khoản',
    'Set password': 'Đặt mật khẩu',
    'Deactivate': 'Ngưng hoạt động',
    'Reactivate': 'Bật lại',
    'Account': 'Tài khoản',
    'Last seen': 'Lần cuối',
    "Changing somebody's level, or turning them off, signs them out at once.":
      'Đổi cấp hoặc ngưng một tài khoản sẽ đăng xuất tài khoản đó ngay lập tức.',
    'This is what they sign in with. It cannot be changed later.':
      'Đây là tên dùng để đăng nhập. Sau này không đổi được.',
    'Give it to them over something other than email, and ask them to change it.':
      'Đưa mật khẩu này qua kênh khác email, và nhắc họ đổi lại.',
    'A level is set by an administrator at the top level, never by the account itself.':
      'Cấp do một tài khoản quản trị cao nhất đặt, không do chính tài khoản tự đặt.',
    '3-40 characters, no spaces': '3-40 ký tự, không dấu cách',
    'At least 8 characters, letters and digits': 'Ít nhất 8 ký tự, có chữ và số',
    'never signed in': 'chưa đăng nhập lần nào',
    'you': 'bạn',

    /* ---- Đề thi / ngân hàng ---- */
    'Tests': 'Đề thi',
    'Create one by hand, or generate it from the question bank':
      'Tạo thủ công, hoặc sinh tự động từ ngân hàng câu hỏi',
    'Generate a test': 'Sinh đề',
    'New test': 'Đề mới',
    'Formats': 'Định dạng',
    'Question Bank': 'Ngân hàng câu hỏi',
    'Test System sections': 'Các mục Hệ thống đề thi',
    'All': 'Tất cả',
    'Draft': 'Nháp',
    'Archived': 'Lưu trữ',
    'Search tests': 'Tìm đề thi',
    'Search by test name…': 'Tìm theo tên đề…',
    'Test': 'Đề thi',
    'Structure': 'Cấu trúc',
    'Updated': 'Cập nhật',
    'Status': 'Trạng thái',
    'Actions': 'Thao tác',
    'Open': 'Mở',
    'Level': 'Trình độ',
    'Details': 'Chi tiết',
    'Generate': 'Sinh đề',
    'Standard paper formats': 'Định dạng đề chuẩn',
    'Notes on the exam': 'Ghi chú về kỳ thi',
    'Whole paper': 'Cả đề',

    /* ---- Quản lý tài khoản ---- */
    'Locked': 'Đã khóa',
    'Student': 'Học viên',
    'Save changes': 'Lưu thay đổi',

    /* ---- Mã kích hoạt ---- */
    'Issue codes': 'Cấp mã',
    'Used': 'Đã dùng',
    'Expired': 'Hết hạn',
    'Plan': 'Gói',
    'When': 'Khi nào',
    'Change': 'Đổi',

    /* ---- Quản trị / cấu hình ---- */
    'Admin account': 'Tài khoản quản trị',
    'Branding': 'Thương hiệu',
    'Shown at the top of the sidebar and on the landing page.':
      'Hiển thị ở đầu thanh bên và trên trang chủ.',
    'Configuration saved.': 'Đã lưu cấu hình.',
    'Save configuration': 'Lưu cấu hình',
    'Exams': 'Các kỳ thi',
    'The fixed catalogue of the platform.': 'Danh mục cố định của nền tảng.',

    /* ---- Khung chung (sidebar + thanh trên) ---- */
    'Home': 'Trang chủ',
    'Profile': 'Hồ sơ',
    /* 'Student' is already above, in the admin block - one entry serves both. */
    'Back to home': 'Về trang chủ',
    'Manage': 'Quản lý',

    /* ---- Đăng nhập / đăng ký / mật khẩu ---- */
    'Your password': 'Mật khẩu của bạn',
    'Password': 'Mật khẩu',
    'Email': 'Email',
    'Username': 'Tên đăng nhập',
    'Show password': 'Hiện mật khẩu',
    /* Đăng ký nói "Đăng ký", đăng nhập nói "Tiếp tục" — cùng một nút, nhưng ở
       trang tạo tài khoản thì người đọc cần biết bấm vào là sẽ có tài khoản mới. */
    'or': 'hoặc',
    'Enter your password.': 'Hãy nhập mật khẩu.',
    'At least 8 characters': 'Tối thiểu 8 ký tự',
    'and the': 'và',
    'Password changed': 'Đã đổi mật khẩu',

    /* ---- Thư viện ---- */
    'Filter by skill': 'Lọc theo kỹ năng',
    'Filter by status': 'Lọc theo trạng thái',

    /* ---- Chi tiết bài thi ---- */
    'Test structure': 'Cấu trúc bài thi',
    'Parts of this test': 'Các phần của bài thi',

    /* ---- Phòng thi ---- */
    'Sitting the test': 'Đang làm bài',
    'Each recording plays once.': 'Mỗi bản ghi chỉ phát một lần.',
    'Finish the part before this one first.': 'Hãy làm xong phần trước đã.',
    'items, one after another. You cannot go back.': 'câu, làm lần lượt từng câu. Không quay lại được.',
    'passages, one after another. You cannot go back.': 'đoạn văn, làm lần lượt từng đoạn. Không quay lại được.',
    'The three replies are read out, not shown. Choose A, B or C.':
      'Ba câu đáp được đọc lên, không hiện chữ. Hãy chọn A, B hoặc C.',
    'seconds for each item.': 'giây cho mỗi câu.',
    'minutes for each item.': 'phút cho mỗi câu.',
    'minutes for each passage and its questions.': 'phút cho mỗi đoạn văn và các câu hỏi đi kèm.',
    'seconds to answer after each recording ends.': 'giây để trả lời sau khi nghe xong.',
    'Example': 'Ví dụ',
    'You hear:': 'Bạn nghe:',
    'Answer:': 'Trả lời:',
    /* Ghi chú chấm bài do khâu chấm rubric ghi lên từng câu. */
    'Awaiting marking': 'Đang chờ chấm',
    'Left blank': 'Bỏ trống',
    'Nothing was recorded for this item.': 'Câu này chưa có bản ghi nào.',
    'The recording could not be read.': 'Không đọc được bản ghi.',
    'Speaking is not marked yet: no transcription service is configured.':
      'Phần Nói chưa chấm được: chưa cấu hình dịch vụ chuyển giọng nói thành chữ.',
    /* Phần D: con số nằm ở node riêng nên chữ quanh nó dịch được. */
    'Write at least': 'Viết tối thiểu',
    'words.': 'từ.',
    'of 100 words': 'trên 100 từ',
    'words - the minimum is met': 'từ - đã đủ mức tối thiểu',
    'Plays once - no replay': 'Phát một lần - không nghe lại',
    'Already played': 'Đã phát',
    'Listen': 'Nghe',
    'Cannot play this': 'Không phát được bản ghi này',
    'The browser blocked autoplay': 'Trình duyệt chặn tự động phát',
    'Connection lost': 'Mất kết nối',
    'Hand in': 'Nộp bài',
    'Hand in now?': 'Nộp bài ngay?',
    'Handed in': 'Đã nộp bài',
    'Go back and carry on': 'Quay lại làm tiếp',
    'See the result': 'Xem kết quả',
    'Multiple choice and gap-fill are already marked. Writing and Speaking are marked against a rubric, so they follow later.':
      'Trắc nghiệm và điền khuyết đã được chấm. Viết và Nói chấm theo thang tiêu chí nên sẽ có sau.',

    /* ---- Kết quả ---- */
    'Band': 'Bậc',
    /* Mức thấp nhất của thang GSE, do server/bands.js trả về bằng tiếng Anh
       như mọi nhãn khác; hiện ở ô "Bậc" và ở vòng tiến độ trang chủ. */
    'below A1': 'dưới A1',
    'out of 10': 'trên 10',

    /* ---- Mã / mua mã ---- */
    'Code': 'Mã',
    'one account': 'một tài khoản',

    /* ---- Hồ sơ / tài khoản ---- */
    'Security': 'Bảo mật',
    'Repeat the new password': 'Nhập lại mật khẩu mới',

    /* ---- Mất kết nối ---- */
    'No network connection': 'Không có kết nối mạng',
    'Your device is offline, so this page could not load. Turn Wi-Fi or mobile data back on and try again - anything you had in progress is still there.':
      'Thiết bị đang ngoại tuyến nên không tải được trang. Bật lại Wi-Fi hoặc dữ liệu di động rồi thử lại - phần bạn đang làm dở vẫn còn nguyên.',

    /* ---- Khu tự học: chỉ phần vỏ giao diện ---- */
    'Filter by level': 'Lọc theo bậc',
    'Linking words': 'Từ nối',
    'Review': 'Ôn tập',

    /* ---- Bảng điều khiển: các nhãn còn lại ---- */
    'Active': 'Đang hiệu lực',

    /* Bản không dấu chấm: chuỗi format của kỳ thi do API gửi về. */
    'Parts A-J, 58 items, AI scored speaking': 'Gồm 10 phần A-J, 58 câu, phần Nói chấm bằng AI',

    /* ---- Ôn tập lặp ngắt quãng ---- */
    'Everything': 'Tất cả',
    'Vocabulary': 'Từ vựng',
    'Voice': 'Giọng đọc',
    'Grammar': 'Ngữ pháp',
    'Again': 'Lại từ đầu',
    'New': 'Mới',
    'Press': 'Bấm',

    /* ---- Trang chủ, sau khi gộp tab Tiến độ vào ---- */
    'Accuracy': 'Độ chính xác',

    /* ---- Luyện thi theo phần (block 4) ---- */
    'Your level': 'Mức của bạn',
    'Leave': 'Thoát',
    'Next': 'Tiếp',
    'Skip': 'Bỏ qua',
    'Back': 'Quay lại'
  };

  function tr(s) {
    if (lang !== 'vi') return s;
    var raw = String(s == null ? '' : s);
    /* Split off the surrounding whitespace so it can be put back untouched:
       an indented <p> in the HTML source is one text node whose value starts
       with a newline and a run of spaces, and eating those would reflow it. */
    var m = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
    var body = m[2];
    if (!body) return raw;
    /* A long sentence is wrapped across several source lines, so the text node
       holds newlines and runs of spaces where the dictionary key has one space.
       Look the flattened form up too, or every long string silently stays
       English however carefully it was translated. */
    var vi = VI[body];
    if (vi == null) vi = VI[body.replace(/\s+/g, ' ')];
    if (vi == null || vi === body) return raw;
    return m[1] + vi + m[3];
  }

  function trTextNode(n) {
    var out = tr(n.nodeValue);
    if (out !== n.nodeValue) n.nodeValue = out;
  }

  var ATTRS = ['placeholder', 'title', 'aria-label'];
  function trAttrs(el) {
    if (!el.getAttribute) return;
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i];
      if (el.hasAttribute(a)) {
        var v = el.getAttribute(a), key = v.trim();
        if (VI[key]) el.setAttribute(a, VI[key]);
      }
    }
  }

  function walk(root) {
    if (lang !== 'vi' || !root) return;
    if (root.nodeType === 3) { trTextNode(root); return; }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    var tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        var p = n.parentNode, nm = p && p.nodeName;
        if (nm === 'SCRIPT' || nm === 'STYLE' || nm === 'NOSCRIPT' || nm === 'TEXTAREA') return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [], n;
    while ((n = tw.nextNode())) nodes.push(n);
    nodes.forEach(trTextNode);
    if (root.nodeType === 1) trAttrs(root);
    if (root.querySelectorAll) {
      Array.prototype.forEach.call(root.querySelectorAll('[placeholder],[title],[aria-label]'), trAttrs);
    }
  }

  function observe() {
    if (lang !== 'vi' || !window.MutationObserver) return;
    new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var added = muts[i].addedNodes;
        for (var j = 0; j < added.length; j++) walk(added[j]);
      }
    }).observe(document.body, { childList: true, subtree: true });
  }

  /* Delegated, so a switch that is injected later - the admin chrome builds its
     sidebar from JS after this file has run - still works, in both languages.
     markToggles() only paints which side is current; the click is handled once
     on the document. */
  function markToggles(root) {
    var btns = (root || document).querySelectorAll('[data-lang]');
    Array.prototype.forEach.call(btns, function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-lang') === lang ? 'true' : 'false');
    });
  }

  function wireToggle() {
    markToggles();
    document.addEventListener('click', function (e) {
      var b = e.target && e.target.closest && e.target.closest('[data-lang]');
      if (b) setLang(b.getAttribute('data-lang'));
    });
    /* Keep the marking right for switches added after load, whatever the language. */
    if (window.MutationObserver) {
      new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          var added = muts[i].addedNodes;
          for (var j = 0; j < added.length; j++) {
            var n = added[j];
            if (n.nodeType === 1 && (n.matches && n.matches('[data-lang]') || n.querySelector && n.querySelector('[data-lang]'))) markToggles(n.parentNode || document);
          }
        }
      }).observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  function setLang(l) {
    if (l !== 'en' && l !== 'vi' || l === lang) { if (l === lang) return; }
    try { localStorage.setItem(KEY, l); } catch (e) {}
    var u = new URL(location.href);
    u.searchParams.delete('lang');
    location.href = u.toString();     // reload cleanly in the chosen language
  }

  function boot() {
    walk(document.body);
    wireToggle();
    document.documentElement.classList.remove('i18n-hide');
    observe();
  }

  window.PREP_I18N = { lang: lang, t: tr, setLang: setLang, dict: VI };
  window.PREP_T = tr;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
