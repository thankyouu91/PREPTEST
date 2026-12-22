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
    'Practise': 'Luyện thi',
    'Sign in': 'Đăng nhập',
    'Sign up': 'Đăng ký',
    'Platform': 'Nền tảng',
    'Support': 'Hỗ trợ',

    /* ---- Hero ---- */
    'Marked automatically': 'Chấm điểm tự động',
    'Unlocked': 'Đã mở',
    'ready': 'sẵn sàng',
    'Listening': 'Nghe',
    'Reading': 'Đọc',
    'Writing': 'Viết',
    'Speaking': 'Nói',

    /* ---- Bộ tài liệu (PDF) ----
       Ruột hai bản PDF vốn đã là tiếng Việt cho cả hai ngôn ngữ giao diện: đó là
       học liệu cho người học Việt Nam, không phải chữ của giao diện. Ở đây chỉ
       dịch phần vỏ quanh nó. */
    'Study pack': 'Tài liệu',
    'The study pack': 'Bộ tài liệu luyện thi',
    'Versant Professional English Test': 'Bài thi tiếng Anh chuyên nghiệp Versant',
    'Parts A-J, 58 items, AI scored speaking.': 'Gồm 10 phần A-J, 58 câu, phần Nói chấm bằng AI.',

    /* ---- Three steps ---- */
    'Create an account': 'Tạo tài khoản',

    /* ---- Pricing ---- */
    'month': 'tháng',
    'months': 'tháng',
    'Ten full sittings, enough to see where you stand.': 'Mười lượt thi đầy đủ, đủ để biết mình đang ở đâu.',
    'Practise without counting, and have something to study between sittings.':
      'Luyện không giới hạn, lại có tài liệu để học giữa các lượt thi.',
    '10 full VPET sittings': '10 lượt thi VPET đầy đủ',
    'Score and CEFR band after every sitting': 'Có điểm và bậc CEFR sau mỗi lượt thi',
    'Practice stops after the tenth sitting': 'Hết lượt thứ mười là dừng',
    'Vocabulary and grammar area stays locked': 'Chưa mở khu từ vựng và ngữ pháp',
    'Score only, no per-part breakdown': 'Chỉ có điểm, không phân tích từng phần',
    'Unlimited VPET sittings': 'Thi VPET không giới hạn',
    'The whole self-study area: vocabulary, grammar, linking words, pronunciation':
      'Toàn bộ khu tự học: từ vựng, ngữ pháp, từ nối, phát âm',
    'Best value per month': 'Tính theo tháng là rẻ nhất',
    /* Ba trang pháp lý đã có thật, nên nhãn "(đang soạn)" cũ bị bỏ hẳn thay vì
       giữ lại: một chuỗi không còn trang nào dùng chỉ chờ ngày bị chép lại nhầm.
       Riêng "Privacy" trước đây chưa từng có bản dịch, nên bản tiếng Việt của
       trang đích vẫn hiện chữ Anh — thêm luôn ở đây. */
    'Terms': 'Điều khoản',
    'Security': 'Bảo mật',
    /* ---- Khung admin ---- */
    'Admin area': 'Khu quản trị',
    'Admin navigation': 'Điều hướng quản trị',
    'Navigation': 'Điều hướng',
    'Reports': 'Báo cáo',
    'Test System': 'Hệ thống đề thi',
    'Account Management': 'Quản lý tài khoản',
    'Codes': 'Mã kích hoạt',
    'Administration': 'Quản trị',
    'View as a student': 'Xem với vai học viên',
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
    'Viewing as a student': 'Đang xem với vai học viên',
    'Back to admin': 'Về trang quản trị',
    'Current password': 'Mật khẩu hiện tại',
    'New password': 'Mật khẩu mới',
    'At least 10 characters, with both letters and digits.': 'Tối thiểu 10 ký tự, có cả chữ và số.',
    'Update password': 'Cập nhật mật khẩu',
    'Cancel': 'Hủy',
    'Close': 'Đóng',
    'Confirm': 'Xác nhận',
    'Try again': 'Thử lại',
    'The data could not be loaded': 'Không tải được dữ liệu',

    /* ---- Báo cáo ---- */
    'Period': 'Kỳ',
    '30 days': '30 ngày',
    'Codes activated': 'Mã đã kích hoạt',
    'Content': 'Nội dung',
    'Tidy-up': 'Dọn dẹp',
    'Top up': 'Bổ sung',
    'Registered': 'Đã đăng ký',
    'Email verified': 'Đã xác thực email',
    'Code activated': 'Đã kích hoạt mã',
    'Exam': 'Kỳ thi',
    'Published': 'Đã xuất bản',
    'Questions': 'Câu hỏi',
    'Following': 'Đang theo dõi',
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
    'Create accounts one at a time or in bulk, and manage each one':
      'Tạo tài khoản lẻ hoặc hàng loạt, và quản lý từng tài khoản',
    'Verified': 'Đã xác thực',
    'Not verified': 'Chưa xác thực',
    'Locked': 'Đã khóa',
    'Search students': 'Tìm học viên',
    'Search by name or email…': 'Tìm theo tên hoặc email…',
    'Bulk create': 'Tạo hàng loạt',
    'New student': 'Học viên mới',
    'Student': 'Học viên',
    'Spent': 'Đã chi',
    'Phone number': 'Số điện thoại',
    'Internal note': 'Ghi chú nội bộ',
    'Save changes': 'Lưu thay đổi',
    'Mark as verified': 'Đánh dấu đã xác thực',
    'Lock the account': 'Khóa tài khoản',
    'Unlock the account': 'Mở khóa tài khoản',
    'Reset the password': 'Đặt lại mật khẩu',
    'Issue a code': 'Cấp mã',
    'Give this account a term': 'Cấp thời hạn cho tài khoản này',
    'Activated codes': 'Mã đã kích hoạt',
    'Orders': 'Đơn hàng',
    'No orders.': 'Chưa có đơn hàng.',

    /* ---- Mã kích hoạt ---- */
    'Issue codes': 'Cấp mã',
    'Used': 'Đã dùng',
    'Unused': 'Chưa dùng',
    'Activated': 'Đã kích hoạt',
    'Revoked': 'Đã thu hồi',
    'Reserved': 'Đã giữ chỗ',
    'Expired': 'Hết hạn',
    'Unlocks': 'Mở khóa',
    'Expires': 'Hết hạn',
    'Plan': 'Gói',
    'Issue to': 'Cấp cho',
    'Find the account': 'Tìm tài khoản',
    'When': 'Khi nào',
    'Activation deadline': 'Hạn kích hoạt',
    'Change': 'Đổi',

    /* ---- Quản trị / cấu hình ---- */
    'Plans': 'Các gói',
    'Admin account': 'Tài khoản quản trị',
    'Branding': 'Thương hiệu',
    'Shown at the top of the sidebar and on the landing page.':
      'Hiển thị ở đầu thanh bên và trên trang chủ.',
    'Tenant palette': 'Bảng màu thương hiệu',
    'Platform-wide notice': 'Thông báo toàn nền tảng',
    'A short line for students, a maintenance window for instance.':
      'Một dòng ngắn cho học viên, ví dụ lịch bảo trì.',
    'Configuration saved.': 'Đã lưu cấu hình.',
    'Save configuration': 'Lưu cấu hình',
    'Exams': 'Các kỳ thi',
    'The fixed catalogue of the platform.': 'Danh mục cố định của nền tảng.',

    /* ---- Khung chung (sidebar + thanh trên) ---- */
    'Home': 'Trang chủ',
    'Library': 'Thư viện',
    'Self-study': 'Tự học',
    'My codes': 'Mã của tôi',
    'Progress': 'Tiến độ',
    'Profile': 'Hồ sơ',
    /* 'Student' is already above, in the admin block - one entry serves both. */
    'Enter code': 'Nhập mã',
    'Enter a code': 'Nhập mã',
    'Back to home': 'Về trang chủ',
    'Manage': 'Quản lý',
    'Got it': 'Đã hiểu',

    /* ---- Bảng điều khiển học viên ---- */
    'Hello,': 'Xin chào,',
    'Your progress': 'Tiến độ của bạn',
    'Active codes': 'Mã đang hiệu lực',
    'tests unlocked': 'bài thi đã mở',

    /* ---- Đăng nhập / đăng ký / mật khẩu ---- */
    'Your password': 'Mật khẩu của bạn',
    'Password': 'Mật khẩu',
    'Email': 'Email',
    'Full name': 'Họ và tên',
    'Username': 'Tên đăng nhập',
    'Show password': 'Hiện mật khẩu',
    'Forgot password?': 'Quên mật khẩu?',
    'No account yet?': 'Chưa có tài khoản?',
    'Create account': 'Tạo tài khoản',
    'Already have an account?': 'Đã có tài khoản?',
    'Continue with Google': 'Tiếp tục với Google',
    /* Đăng ký nói "Đăng ký", đăng nhập nói "Tiếp tục" — cùng một nút, nhưng ở
       trang tạo tài khoản thì người đọc cần biết bấm vào là sẽ có tài khoản mới. */
    'or': 'hoặc',
    'Enter your password.': 'Hãy nhập mật khẩu.',
    'That email address is not valid.': 'Địa chỉ email không hợp lệ.',
    'At least 8 characters, letters and numbers': 'Tối thiểu 8 ký tự, có chữ và số',
    'At least 8 characters': 'Tối thiểu 8 ký tự',
    'Password needs at least 8 characters, with both letters and numbers.':
      'Mật khẩu cần tối thiểu 8 ký tự, gồm cả chữ và số.',
    'That phone number does not look right - e.g. 0912345678.':
      'Số điện thoại chưa đúng - ví dụ 0912345678.',
    'and the': 'và',
    'Reset password': 'Đặt lại mật khẩu',
    'Password changed': 'Đã đổi mật khẩu',
    'That link is not valid': 'Liên kết không hợp lệ',

    /* ---- Thư viện ---- */
    'Filter by skill': 'Lọc theo kỹ năng',
    'Filter by status': 'Lọc theo trạng thái',
    'Skill: all': 'Kỹ năng: tất cả',

    /* ---- Chi tiết bài thi ---- */
    'Test structure': 'Cấu trúc bài thi',
    'Parts of this test': 'Các phần của bài thi',

    /* ---- Phòng thi ---- */
    'Sitting the test': 'Đang làm bài',
    'Each recording plays once.': 'Mỗi bản ghi chỉ phát một lần.',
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
    'This part has no questions yet, so there is nothing to sit. It is on the paper because the exam has it - your result will not count it.':
      'Phần này chưa có câu hỏi nào nên chưa làm được. Nó vẫn nằm trên đề vì kỳ thi thật có phần này - kết quả của bạn sẽ không tính phần này.',
    'Hand in': 'Nộp bài',
    'Hand in now?': 'Nộp bài ngay?',
    'Handed in': 'Đã nộp bài',
    'Go back and carry on': 'Quay lại làm tiếp',
    'See the result': 'Xem kết quả',
    'Multiple choice and gap-fill are already marked. Writing and Speaking are marked against a rubric, so they follow later.':
      'Trắc nghiệm và điền khuyết đã được chấm. Viết và Nói chấm theo thang tiêu chí nên sẽ có sau.',

    /* ---- Kết quả ---- */
    'Test result': 'Kết quả bài thi',
    'Overall': 'Tổng thể',
    'Band': 'Bậc',
    /* Mức thấp nhất của thang GSE, do server/bands.js trả về bằng tiếng Anh
       như mọi nhãn khác; hiện ở ô "Bậc" và ở vòng tiến độ trang chủ. */
    'below A1': 'dưới A1',
    'out of 10': 'trên 10',
    'Mark per skill': 'Điểm từng kỹ năng',
    'The part-by-part breakdown': 'Phân tích từng phần',
    'Part by part, item by item': 'Từng phần, từng câu',
    'No result yet': 'Chưa có kết quả',
    'Sit another test': 'Làm bài khác',
    'See the price list': 'Xem bảng giá',
    'Your own answers are kept here so you can compare. The correct answers are not shown, because the paper is still used for later sittings.':
      'Câu trả lời của bạn được giữ lại để đối chiếu. Đáp án đúng không hiển thị, vì đề còn dùng cho các lượt thi sau.',

    /* ---- Mã / mua mã ---- */
    'Activation code': 'Mã kích hoạt',
    'Code': 'Mã',
    'Unlocked.': 'Đã mở khóa.',
    'Price list': 'Bảng giá',
    'one account': 'một tài khoản',
    'You will be taken to the payment provider and brought straight back. Your code is issued the moment the payment settles, and it works for one account only.':
      'Bạn sẽ được chuyển sang cổng thanh toán rồi quay lại ngay. Mã được cấp ngay khi thanh toán hoàn tất, và chỉ dùng cho một tài khoản.',

    /* ---- Hồ sơ / tài khoản ---- */
    'Security': 'Bảo mật',
    'Notifications': 'Thông báo',
    'Order history': 'Lịch sử đơn hàng',
    'Repeat the new password': 'Nhập lại mật khẩu mới',
    'Enter your current password.': 'Hãy nhập mật khẩu hiện tại.',
    'A new password needs at least 8 characters, with both letters and digits.':
      'Mật khẩu mới cần tối thiểu 8 ký tự, gồm cả chữ và số.',
    'That setting could not be saved.': 'Không lưu được cài đặt này.',
    'Paid': 'Đã thanh toán',
    'Awaiting payment': 'Chờ thanh toán',
    'Refunded': 'Đã hoàn tiền',

    /* ---- Mất kết nối ---- */
    'No network connection': 'Không có kết nối mạng',
    'Your device is offline, so this page could not load. Turn Wi-Fi or mobile data back on and try again - anything you had in progress is still there.':
      'Thiết bị đang ngoại tuyến nên không tải được trang. Bật lại Wi-Fi hoặc dữ liệu di động rồi thử lại - phần bạn đang làm dở vẫn còn nguyên.',

    /* ---- Khu tự học: chỉ phần vỏ giao diện ---- */
    'Filter by level': 'Lọc theo bậc',
    'Irregular verbs': 'Động từ bất quy tắc',
    'Linking words': 'Từ nối',
    'Clauses': 'Mệnh đề',
    'Conditionals': 'Câu điều kiện',
    'Tenses': 'Các thì',
    'Review': 'Ôn tập',

    /* ---- Bảng điều khiển: các nhãn còn lại ---- */
    'Start practising': 'Bắt đầu luyện',
    'All exams': 'Tất cả kỳ thi',
    'Active': 'Đang hiệu lực',
    'Mua code': 'Mua mã',

    /* ---- Nội dung gói, do server gửi kèm (server/data/plans.js) ----
       Dịch ở đây thay vì thêm cột tiếng Việt vào plans.js: mỗi chuỗi là trọn
       một nút văn bản nên từ điển khớp được, và giá cả vẫn chỉ có một nguồn. */
    'Ten full sittings to see where you stand.': 'Mười lượt thi đầy đủ để biết bạn đang ở đâu.',
    '10 full VPET sittings in one month': '10 lượt thi VPET đầy đủ trong một tháng',
    'Every part of the test, exactly as the real thing': 'Đủ mọi phần của bài thi, đúng như thật',
    'Score only - no per-part breakdown or written feedback':
      'Chỉ có điểm - không phân tích từng phần hay nhận xét',
    'Practise without counting, and study between sittings.':
      'Luyện không giới hạn, và có cái để học giữa các lượt thi.',
    'Unlimited VPET sittings for 3 months': 'Thi VPET không giới hạn trong 3 tháng',
    'Unlimited VPET sittings for 6 months': 'Thi VPET không giới hạn trong 6 tháng',
    'Full self-study area: vocabulary, grammar, linking words, pronunciation':
      'Toàn bộ khu tự học: từ vựng, ngữ pháp, từ nối, phát âm',
    'Detailed report: every part scored, with written feedback':
      'Báo cáo chi tiết: chấm từng phần, kèm nhận xét',
    'New practice sets as they are published': 'Bộ đề mới ngay khi phát hành',
    'Six months, for a target date that is further out.': 'Sáu tháng, cho ngày thi còn xa.',
    /* Bản không dấu chấm: chuỗi format của kỳ thi do API gửi về. */
    'Parts A-J, 58 items, AI scored speaking': 'Gồm 10 phần A-J, 58 câu, phần Nói chấm bằng AI',

    /* ---- Ôn tập lặp ngắt quãng ---- */
    'Coming soon': 'Sắp có',
    'Everything': 'Tất cả',
    'Vocabulary': 'Từ vựng',
    'Voice': 'Giọng đọc',
    'Grammar': 'Ngữ pháp',
    'Again': 'Lại từ đầu',
    'New': 'Mới',
    'Check again': 'Kiểm tra lại',
    'Press': 'Bấm',
    'Space': 'Space',

    /* ---- Xếp lớp, ôn tập, kế hoạch tuần (blocks 3.5, 5, 6) ----
       Những chuỗi này trước đây nằm trong data-en/data-vi trên chính thẻ HTML,
       mà không có đoạn mã nào đọc hai thuộc tính đó. Xem ghi chú ở cuối tệp. */
    'What to do next': 'Việc nên làm tiếp',
    'Writing and Speaking are placed later, from your first real paper.':
      'Phần Viết và Nói sẽ được xếp sau, từ bài thi đầy đủ đầu tiên của bạn.',
    /* Bài giảng ngữ pháp dẫn sang màn ôn tập của đúng chủ đề đó. */
    'Practice': 'Luyện tập',
    'This set': 'Lượt này',

    /* ---- Trang chủ, sau khi gộp tab Tiến độ vào ---- */
    'Where you stand': 'Bạn đang ở đâu',
    'not measured': 'chưa đo',
    'Accuracy': 'Độ chính xác',
    'Part practice': 'Luyện theo phần',
    'Revision': 'Ôn tập',
    'What to do next': 'Việc nên làm tiếp',

    /* ---- Luyện thi theo phần (block 4) ---- */
    'Your level': 'Mức của bạn',
    'Leave': 'Thoát',
    'Next': 'Tiếp',
    'Skip': 'Bỏ qua',
    'Another one': 'Làm tiếp lượt nữa',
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
