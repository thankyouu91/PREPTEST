/**
 * The words on the score report: what a CEFR band means for each skill, two
 * things to practise next, and a fixed note on what each skill covers.
 *
 * Keyed by the base band ('B1+' reads as B1). Plain Vietnamese, written the way
 * a teacher would say it to a student across the desk.
 */
'use strict';

const BANDS = ['belowA1', 'A1', 'A2', 'B1', 'B2', 'C1', 'C2'];

/** 'B1+' → 'B1', 'below A1' → 'belowA1', '≤ B1+' → 'B1'. null for anything else. */
function bandKey(cefr) {
  const s = String(cefr || '').replace(/^≤\s*/, '').replace('+', '').trim();
  if (/^below\s*A1$/i.test(s)) return 'belowA1';
  return BANDS.includes(s) ? s : null;
}

const OVERALL = {
  belowA1: 'Bạn mới bắt đầu với tiếng Anh. Bạn nhận ra một số từ quen thuộc, nhưng chưa tự đặt được câu. Nên học lại từ vựng và mẫu câu cơ bản trước khi luyện đề.',
  A1: 'Bạn hiểu và dùng được những câu rất đơn giản về bản thân và đời sống hằng ngày, khi người nói chậm và rõ. Với những gì vượt ra ngoài chủ đề quen thuộc, bạn còn gặp khó.',
  A2: 'Bạn xử lý được các tình huống quen thuộc như mua bán, hỏi đường, kể việc mình làm. Câu còn ngắn và hay lặp một vài cấu trúc, nhưng người nghe vẫn hiểu ý bạn.',
  B1: 'Bạn nắm được ý chính khi nghe và đọc về chủ đề quen thuộc, và tự diễn đạt được kinh nghiệm, ý kiến của mình. Gặp chủ đề lạ hoặc tốc độ nhanh thì bạn còn hụt.',
  B2: 'Bạn theo được phần lớn các cuộc trao đổi và bài viết có độ khó vừa phải, kể cả về chủ đề không quen. Bạn trình bày và bảo vệ được quan điểm, lỗi còn có nhưng ít làm sai ý.',
  C1: 'Bạn dùng tiếng Anh linh hoạt trong học tập và công việc. Bạn hiểu được văn bản dài, ý ngầm, và diễn đạt trôi chảy, có tổ chức. Phần còn lại chủ yếu là độ chính xác và cách dùng từ tinh tế.',
  C2: 'Bạn dùng tiếng Anh gần như người bản ngữ có học vấn: hiểu hầu hết mọi thứ nghe và đọc, diễn đạt chính xác cả những sắc thái nhỏ. Việc cần làm là giữ thói quen dùng tiếng Anh đều đặn.'
};

const SKILLS = {
  speaking: {
    about: 'Phần Nói đánh giá khả năng nói thành câu rõ ràng, đúng ngữ pháp, đủ ý và đúng yêu cầu đề. Bài nói được chuyển thành chữ rồi chấm, nên điểm phản ánh từ ngữ và câu cú bạn dùng, chưa đo phát âm hay độ trôi chảy.',
    bands: {
      belowA1: ['Bạn chưa nói được câu hoàn chỉnh, chủ yếu là từ đơn lẻ hoặc bỏ trống.',
        ['Mỗi ngày tập nói to 5 câu giới thiệu bản thân: tên, tuổi, nơi ở, công việc, sở thích.', 'Nghe một câu mẫu ngắn rồi nhại lại ngay, làm đi làm lại đến khi nói không cần nhìn.']],
      A1: ['Bạn nói được những câu rất ngắn về bản thân và việc quen thuộc, còn ngắt quãng và hay thiếu động từ.',
        ['Tập trả lời câu hỏi bằng câu đầy đủ có chủ ngữ và động từ, thay vì chỉ một từ.', 'Ghi âm mình nói 30 giây về một chủ đề quen, nghe lại và sửa những chỗ thiếu động từ.']],
      A2: ['Bạn nói được về việc hằng ngày và kể lại việc đã làm bằng câu đơn giản, dù còn sai thì và lặp cấu trúc.',
        ['Luyện kể chuyện theo thứ tự "trước tiên… sau đó… cuối cùng…" để câu có mạch.', 'Chú ý thì quá khứ khi kể chuyện đã xảy ra; tự kiểm lại các động từ sau mỗi lần ghi âm.']],
      B1: ['Bạn trả lời được đúng trọng tâm câu hỏi và nêu được lý do cho ý kiến của mình. Câu dài hơn thì bắt đầu lủng củng.',
        ['Mỗi ý kiến, tập nói kèm một lý do và một ví dụ cụ thể.', 'Học thêm từ nối như however, although, as a result và dùng chúng khi nói.']],
      B2: ['Bạn nói khá mạch lạc, trình bày được ưu nhược điểm và giữ được chủ đề. Lỗi còn có nhưng hiếm khi làm người nghe hiểu sai.',
        ['Luyện các câu trả lời dài 1–2 phút có mở ý, phát triển và kết lại rõ ràng.', 'Thay những từ quá chung (good, bad, thing) bằng từ chính xác hơn theo từng chủ đề.']],
      C1: ['Bạn nói trôi chảy, có tổ chức, dùng được cấu trúc phức tạp và từ vựng phong phú khi bàn về chủ đề trừu tượng.',
        ['Tập diễn đạt cùng một ý theo hai, ba cách khác nhau để linh hoạt hơn.', 'Nghe các bài nói, phỏng vấn thật và ghi lại cách người nói dẫn dắt, nhấn ý.']],
      C2: ['Bạn nói chính xác, tự nhiên, điều chỉnh được giọng điệu theo người nghe và tình huống.',
        ['Duy trì việc nói tiếng Anh thường xuyên, ví dụ thuyết trình hoặc thảo luận chuyên môn.', 'Chú ý thêm thành ngữ và cách nói giảm, nói tránh để sắc thái thật đúng.']]
    }
  },
  listening: {
    about: 'Phần Nghe đánh giá khả năng hiểu tiếng Anh nói ở tốc độ tự nhiên: nắm ý chính, bắt chi tiết như số, tên, thời gian, và hiểu thái độ của người nói. Mỗi đoạn chỉ được nghe số lần đề cho phép.',
    bands: {
      belowA1: ['Bạn nhận ra được một vài từ rời rạc nhưng chưa theo được câu.',
        ['Nghe các đoạn hội thoại rất ngắn có phụ đề, mỗi ngày 10 phút.', 'Học chắc số đếm, ngày tháng, giờ giấc vì chúng xuất hiện rất nhiều trong bài nghe.']],
      A1: ['Bạn hiểu được câu ngắn, nói chậm về chủ đề quen như gia đình, mua sắm, giờ giấc.',
        ['Nghe lại một đoạn ngắn nhiều lần, lần cuối thử chép lại từng câu.', 'Tập nghe và ghi số điện thoại, giá tiền, giờ hẹn cho thật nhanh.']],
      A2: ['Bạn nắm được ý chính của đoạn nói rõ ràng về việc hằng ngày, nhưng dễ sót chi tiết khi người nói nhanh.',
        ['Trước khi nghe, đọc câu hỏi và đoán xem cần bắt loại thông tin gì.', 'Luyện chép chính tả từng câu ngắn để quen cách nối âm.']],
      B1: ['Bạn hiểu ý chính và phần lớn chi tiết khi chủ đề quen và người nói rõ ràng. Với giọng lạ hoặc tốc độ nhanh, bạn hay bỏ sót.',
        ['Nghe podcast hoặc bản tin chậm cho người học, mỗi ngày một bài, tóm tắt lại bằng 2–3 câu.', 'Tập nghe các giọng khác nhau (Anh, Mỹ, Úc) để không bị bất ngờ.']],
      B2: ['Bạn theo được bài nói dài và lập luận khá phức tạp ở tốc độ bình thường, miễn là chủ đề không quá chuyên sâu.',
        ['Nghe bài giảng hoặc phỏng vấn thật, ghi chú các ý chính trong lúc nghe.', 'Chú ý các từ báo hiệu đổi ý (but, actually, on the other hand) vì đáp án thường nằm sau chúng.']],
      C1: ['Bạn hiểu được bài nói dài, kể cả khi ý không được nói thẳng ra và cấu trúc không rõ ràng.',
        ['Nghe các chương trình thảo luận nhiều người nói chen nhau để luyện bắt ý nhanh.', 'Tập nhận ra thái độ, giọng mỉa mai hay ngụ ý của người nói, không chỉ nội dung.']],
      C2: ['Bạn hiểu gần như mọi thứ nghe được, ở mọi tốc độ, kể cả giọng địa phương và cách nói thân mật.',
        ['Duy trì nghe nội dung chuyên ngành và giải trí bằng tiếng Anh hằng ngày.', 'Thử nghe mà không có phụ đề ở cả những chủ đề bạn ít quen.']]
    }
  },
  writing: {
    about: 'Phần Viết đánh giá khả năng viết đúng yêu cầu đề: đủ ý, bố cục rõ, câu đúng ngữ pháp, từ dùng chính xác và đủ độ dài tối thiểu. Bài viết thiếu số từ hoặc lạc đề sẽ bị trừ điểm nhiều.',
    bands: {
      belowA1: ['Bạn chưa viết được câu hoàn chỉnh, hoặc bài còn bỏ trống.',
        ['Tập chép và viết lại các câu mẫu đơn giản về bản thân.', 'Học cách viết đúng một câu: chủ ngữ, động từ, phần còn lại.']],
      A1: ['Bạn viết được câu rất đơn giản về bản thân, thông tin còn rời rạc và hay sai chính tả.',
        ['Mỗi ngày viết 5 câu về một chủ đề quen, rồi tự kiểm chính tả và dấu câu.', 'Học các từ nối đơn giản and, but, because để nối câu.']],
      A2: ['Bạn viết được tin nhắn, đoạn văn ngắn về việc quen thuộc, nhưng câu còn đơn điệu và lỗi thì khá nhiều.',
        ['Viết đoạn văn 60–80 từ có câu mở, vài câu ý và câu kết.', 'Lập danh sách lỗi hay gặp của mình (thì, số ít số nhiều) và rà lại trước khi nộp.']],
      B1: ['Bạn viết được bài có ý rõ về chủ đề quen, nêu được ý kiến và lý do. Bố cục và từ vựng còn đơn giản.',
        ['Trước khi viết, dành 3 phút gạch đầu dòng ý cho từng đoạn.', 'Tập viết câu phức với which, who, although để câu đa dạng hơn.']],
      B2: ['Bạn viết được bài rõ ràng, có lập luận, chia đoạn hợp lý. Lỗi ngữ pháp nhỏ còn có nhưng ít ảnh hưởng đến ý.',
        ['Mỗi đoạn chỉ một ý chính, câu đầu đoạn nêu luôn ý đó.', 'Viết xong đọc lại một lượt chỉ để soát lỗi, tách khỏi lượt sửa ý.']],
      C1: ['Bạn viết mạch lạc, có tổ chức tốt, dùng từ và cấu trúc đa dạng, phù hợp mục đích bài viết.',
        ['Luyện viết các dạng khác nhau (thư trang trọng, báo cáo, bài luận) để chỉnh giọng văn cho đúng.', 'Cắt bớt câu dài và từ thừa, để mỗi câu nói đúng một điều.']],
      C2: ['Bạn viết chính xác, trôi chảy, có phong cách, xử lý được cả chủ đề phức tạp.',
        ['Đọc văn bản mẫu chất lượng cao và chú ý cách tác giả chuyển ý.', 'Nhờ người khác đọc bài để kiểm tra độ rõ ràng với người đọc không chuyên.']]
    }
  },
  reading: {
    about: 'Phần Đọc đánh giá khả năng hiểu văn bản viết: tìm thông tin cụ thể, nắm ý chính, hiểu cách các câu và đoạn liên kết với nhau, và đoán nghĩa từ trong ngữ cảnh.',
    bands: {
      belowA1: ['Bạn nhận ra một số từ quen nhưng chưa hiểu được câu.',
        ['Đọc biển báo, thực đơn, nhãn hàng bằng tiếng Anh và tra từ mới.', 'Học 10 từ thông dụng mỗi ngày kèm câu ví dụ.']],
      A1: ['Bạn hiểu được câu ngắn, đơn giản như thông báo, tin nhắn, mẫu đơn.',
        ['Đọc truyện rất ngắn dành cho người mới học, không tra từng từ mà đoán ý trước.', 'Tập tìm nhanh thông tin cụ thể như tên, ngày, giá trong một văn bản ngắn.']],
      A2: ['Bạn đọc hiểu được văn bản ngắn về chủ đề quen như thư, quảng cáo, hướng dẫn đơn giản.',
        ['Đọc lướt để biết văn bản nói về gì trước, rồi mới đọc kỹ để trả lời câu hỏi.', 'Gạch chân từ khóa trong câu hỏi và tìm từ đồng nghĩa của nó trong bài.']],
      B1: ['Bạn hiểu được ý chính của bài báo, email, văn bản thông tin về chủ đề quen. Bài dài hoặc nhiều từ mới thì bạn chậm lại.',
        ['Mỗi ngày đọc một bài báo ngắn, viết một câu tóm tắt ý chính.', 'Tập đoán nghĩa từ mới qua câu xung quanh trước khi tra từ điển.']],
      B2: ['Bạn đọc hiểu được bài dài, có lập luận, nhận ra quan điểm của người viết.',
        ['Đọc bài bình luận, xã luận và tự hỏi: tác giả muốn thuyết phục mình điều gì?', 'Chú ý từ nối và đại từ (this, these, such) để theo mạch ý giữa các câu.']],
      C1: ['Bạn hiểu được văn bản dài, phức tạp, kể cả ý ngầm và giọng văn của tác giả.',
        ['Đọc tài liệu chuyên ngành hoặc sách bằng tiếng Anh thường xuyên.', 'Luyện tốc độ: đặt giờ cho mỗi bài và giữ độ chính xác.']],
      C2: ['Bạn đọc hiểu hầu như mọi loại văn bản, kể cả văn chương và văn bản học thuật trừu tượng.',
        ['Duy trì đọc rộng nhiều thể loại để giữ vốn từ.', 'Đọc chậm lại ở những câu có nhiều tầng nghĩa và thử diễn đạt lại bằng lời của mình.']]
    }
  }
};

const PENDING = 'Phần này chưa có điểm. Nhận xét sẽ hiện khi chấm xong.';

/** The overall paragraph for a CEFR band. */
function overallText(cefr) {
  const k = bandKey(cefr);
  return { text: k ? OVERALL[k] : PENDING };
}

/** `{ text, tips, about }` for one skill at a CEFR band; text says "pending" when there is no band. */
function skillText(skill, cefr) {
  const s = SKILLS[skill];
  const k = bandKey(cefr);
  const hit = k ? s.bands[k] : null;
  return { text: hit ? hit[0] : PENDING, tips: hit ? hit[1].slice() : [], about: s.about };
}

module.exports = { bandKey, overallText, skillText, BANDS };
