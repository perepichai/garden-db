// Words the name rules take for a person in ONE record, although the record shows they are not: places, ordinary words,
// institutes, brands, varieties and products. Audited by record; nothing here applies to any other record, so a person
// spelled the same elsewhere is still removed. NEVER put a personal name here.
// Records are found by their stable id (source_doc_id); the row number in the comment is for people only.
export const notNames: { id: string; words: string[] }[] = [
  { id: 'UgxHtT9gMPqnZwQCZE94AaABAg.9TE6AwjwSy59TRJ-UN-G5U', words: ['Оскар'] }, // answer №45
  { id: 'UgzUQmdOYajLEY8cWX54AaABAg.9MAA3xPrDTI9MAAefKWcU7', words: ['Сподіваюся'] }, // answer №68
  { id: 'UgxwOVMaP3rlIltO-9N4AaABAg.9LNqqMLnUfx9LRmAky3YvF', words: ['Приднестровье', 'Абхазия', 'Ага'] }, // answer №79
  { id: 'UgyRFtKrbLV0VfNXnxB4AaABAg.9Ve3Rvb8BQu9XiBpxOCOaw', words: ['Арена'] }, // answer №100
  { id: 'UgxnQbt4TeHrSOzvqWt4AaABAg.901wmYFpCPK903VYlwbvKm', words: ['Спс'] }, // answer №114
  { id: 'UgxnQbt4TeHrSOzvqWt4AaABAg.901wmYFpCPK908980AOCJ3', words: ['Орфографическая'] }, // answer №117
  { id: 'UgxRmHEYw2Mjsyoob6x4AaABAg.8xNLAUyZhxg8xQC1n3QLwW', words: ['Млиеве'] }, // answer №133
  { id: 'UgzqkmG4SNg8eJ6SSxN4AaABAg.8t3Ff3uTDkz8t5VnIaRNU0', words: ['Ярослава', 'Ярославна'] }, // answer №141
  { id: 'UgzF3d17kP_WbtXqbDB4AaABAg.8w5Mr6Y0iBo8w7T6L-AJwY', words: ['Интер'] }, // answer №146
  { id: 'UgwkpsxDb7gEfr4GUBd4AaABAg.8tDXPlcqPhi8tQNZeTt5Ko', words: ['Яна'] }, // answer №155
  { id: 'Ugy7mx77Irm0lN7GD-54AaABAg.8frcjYfjM-w8rIEdjB3cwf', words: ['Кристалон'] }, // answer №164
  { id: 'UgyQ7vb8IMRtGifqvWF4AaABAg.8ezDNYS50bc8rIOiNy93YE', words: ['Стелла', 'Санбурст', 'Стаккато'] }, // answer №178
  { id: 'UgwI_W4853MJO0xByIl4AaABAg.8bFeQbZdYER8rQ7xxOa4Bx', words: ['Sovereign'] }, // answer №196
  { id: 'Ugyjz4Efv3BKwAwj6OV4AaABAg.9p39FGPyc7n9p4JP9sETLg', words: ['Заявить'] }, // answer №220
  { id: 'UgxCs7MqLuxBMqFgIox4AaABAg.9qBSPrar6HQ9qG90kX5iI6', words: ['Нюанс'] }, // answer №228
  { id: 'UgxijX1G_q_Tdgwmw2h4AaABAg.9qqVbBQF94W9qqkXk6X1g9', words: ['Бахчисарая', 'Ай', 'Петри', 'Осетии'] }, // answer №247
  { id: 'UgwafZUsRijFuNAXzU54AaABAg.9qrkli6n7Fm9qt8E8K_BX4', words: ['Опишите'] }, // answer №249
  { id: 'UgyFfuUF72CYyLPe3hB4AaABAg.9qoj0SfvSJe9qpRNx2c1TN', words: ['Фолвер'] }, // answer №258
  { id: 'UgygPjAx9fLjPoYogDl4AaABAg.9qpw1EOrs189qqic9HeSkJ', words: ['Рассеяность'] }, // answer №273
  { id: 'UgxhWQaNLYl4i8gK4th4AaABAg.9u9iKRtE4G09uC-1w0_p6O', words: ['Учтите'] }, // answer №276
  { id: 'UgzouW4-9T_UlbBaNnN4AaABAg.ATIJO2sYfwiATIMr3l6F-_', words: ['Звісно'] }, // answer №301
  { id: 'UgzaKL1OaTy1Wvhohy14AaABAg.ATINbL9raDoATIRXqsj2cq', words: ['Подивіться'] }, // answer №305
  { id: 'Ugzoy10Jx_vVR5ZoHsZ4AaABAg.ATRbL6u_jFzATRz_vbW3vQ', words: ['Боже', 'Краса'] }, // answer №319
  { id: 'UgxRZAYpXqdO9NzvZEF4AaABAg.ATjbLQhcjhvATjxOiFvd9l', words: ['Дополнение'] }, // answer №344
  { id: 'UgxRZAYpXqdO9NzvZEF4AaABAg.ATjbLQhcjhvAVHpRPJWWd1', words: ['Позиция'] }, // answer №345
  { id: 'Ugw4L5dcYc9uvifVU-N4AaABAg.AUbEZCu20QYAUmtrOCKt4n', words: ['Ответ', 'Пародія'] }, // answer №349
  { id: 'Ugw4L5dcYc9uvifVU-N4AaABAg.AUbEZCu20QYAVHq46xkaGf', words: ['Пародія'] }, // answer №350
  { id: 'UgwtL-WH53woZB91Tf94AaABAg.AUhWTxuz9LsAUhgOdBFbrO', words: ['Фелко'] }, // answer №434
  { id: 'UgwacTxlhavevWhBPpN4AaABAg.AUhtqmseEHnAUjgTmN2GCs', words: ['Взагалі'] }, // answer №447
  { id: 'UgyGWcvjOysdg4SK6D14AaABAg.AUqnN7e1ekNAUr4ZrnqvFX', words: ['Дивлюся'] }, // answer №457
  { id: 'UgyZvEUT7v7K-Z05mXp4AaABAg.AVmkOS4NaQBAVmzPCpGTCJ', words: ['Шкода'] }, // answer №477
  { id: 'UgwAM0nU1d0WUv1SP1x4AaABAg.AW2yz6Zzk8nAY3rNDMStGZ', words: ['Карб'] }, // answer №478
  { id: 'Ugx9N6Mr21CmHOXEyyh4AaABAg.AUG6AxErP7IAUGBBMBvbuc', words: ['Біля', 'Уманя'] }, // answer №514
  { id: 'UgzBh73Q3hkAzcAjZUB4AaABAg.AUGJAPbGHNpAUGMrxFWKn8', words: ['Ответ'] }, // answer №517
  { id: 'UgymrtpmDDP2UN-TPK14AaABAg.AUGvW3WC1X0AUI757WHLFP', words: ['Мичигане'] }, // answer №520
  { id: 'UgySPoUDCQYE-hD8ZJh4AaABAg.AYvp3VEQViUAZOgkjjLdrW', words: ['Ответ'] }, // answer №547
  { id: 'UgzcZZPRbfuda5VbuzZ4AaABAg.AFyTrwANgjcAFz6TB517-T', words: ['Дон', 'Кихота'] }, // answer №557
  { id: 'UgytjZ21TSjmr-j46hp4AaABAg.A5qRJmjBvwoA5rjFfgI_wk', words: ['Руси'] }, // answer №575
  { id: 'UgzfBE0vn3TixRAw4tF4AaABAg.A5hpoznEbqBA5pByhzEtDE', words: ['Голдена'] }, // answer №598
  { id: 'Ugx6Ml9HDjUmK3wsS654AaABAg.A4wXPo0YEyqAC4-veqqU-L', words: ['Впрочем'] }, // answer №606
  { id: 'UgwYY1MLr4YstZLGaC54AaABAg.A4iYGPmnaljA4jSeuC7IUi', words: ['Фердіва'] }, // answer №607
  { id: 'UgzIFnlqr8gWWtTnP8p4AaABAg.A2TDudmtLYoA2UQ0N1JJGx', words: ['біля'] }, // answer №655
  { id: 'UgyK9krqbZk9nOQ_a0J4AaABAg.A37aPvF5TqMA4m771JtO6S', words: ['Христос', 'Воскрес'] }, // answer №671
  { id: 'UgwUe2KYAgWlbsMh5a94AaABAg.A24bzFcjZhzA276Q7YwY7I', words: ['Мера'] }, // answer №677
  { id: 'UgytvQAO1eT6q1LH0QZ4AaABAg.AAPcDqIfoOEAE9F9d661n3', words: ['Мерседеса'] }, // answer №694
  { id: 'Ugwf2vDrNTp_8w856wR4AaABAg.9yBhEkv0TAE9yBpK_-p429', words: ['Люпина'] }, // answer №707
  { id: 'UgwFdAPlMKVYX8kjU394AaABAg.9wytkJo_Vqj9wz5yoHzO6-', words: ['панели'] }, // answer №714
  { id: 'UgwUX4L966tpypElBTZ4AaABAg.9s-wIZLwqTr9s19n42qly4', words: ['Феррара'] }, // answer №742
  { id: 'Ugz18TaVUATnaCvHVel4AaABAg.9nbk-ZyrAZp9ny9AnKb4iO', words: ['Тупенько'] }, // answer №767
  { id: 'UgyGT5ai17_-zH3lRUV4AaABAg.9jZugsfN_Rh9khSqWd_XSJ', words: ['Учёт', 'учете'] }, // answer №782
  { id: 'UgyoCT0EgPDLph7VyxF4AaABAg.9kpvbqxu_M-9lpO5fAapnM', words: ['Рыб'] }, // answer №783
  { id: 'UgwpzYxBK9dVllpaYv54AaABAg.9CPvI5VkWVZ9CSwJunhMx0', words: ['Биографический'] }, // answer №804
  { id: 'Ugwbx_evHPA0--qH7aF4AaABAg.9COSKOIDaze9CSv_KWYg6Q', words: ['Анжеленами'] }, // answer №808
  { id: 'UgymnX_XJlmJECvETIR4AaABAg.9MMfTnkcCCi9MPOaI3P7hW', words: ['Західну'] }, // answer №814
  { id: 'ySbNIJENl9Q@0', words: ['Анд'] }, // transcript №22
  { id: 'aVNWG-DYsas@940', words: ['Sonnet'] }, // transcript №36
  { id: 'aVNWG-DYsas@1162', words: ['Феррара'] }, // transcript №38
  { id: 's9hv7PxnE1I@663', words: ['Unlimited', 'Fire', 'серия'] }, // transcript №60
  { id: 'f-GVqUx_f28@109', words: ['Клинтон', 'подобные'] }, // transcript №109
  { id: 'f-GVqUx_f28@335', words: ['Бордо'] }, // transcript №111
  { id: 'f-GVqUx_f28@471', words: ['Green'] }, // transcript №112
  { id: '8VlBhhWOQhQ@180', words: ['Fermina'] }, // transcript №127
  { id: '3x_FFOBl2w8@179', words: ['Тонкости'] }, // transcript №130
  { id: 'luohUMlhugQ@26', words: ['Вводная'] }, // transcript №141
  { id: 'F-urEaQiygI@316', words: ['Gala'] }, // transcript №165
  { id: 'bJtisjOZTkc@64', words: ['Лайфхак'] }, // transcript №188
  { id: 'p9CPMk6c8SI@387', words: ['Липосан'] }, // transcript №210
  { id: 'p9CPMk6c8SI@531', words: ['Генриетта'] }, // transcript №211
  { id: 'BeWX0HsnLiA@89', words: ['Джена', 'Голд'] }, // transcript №215
  { id: 'HGmoQD6jApY@222', words: ['Клинтон', 'Кас'] }, // transcript №234
  { id: 'ejZgPfV2J58@0', words: ['Green', 'Three'] }, // transcript №261
  { id: 'IPXj6qwgA9k@360', words: ['Areko'] }, // transcript №296
  { id: 'iW1sSgz5KLQ@426', words: ['Фердинанд', 'Лори'] }, // transcript №301
  { id: 'PiP-fy6-WF8@195', words: ['Оканаган'] }, // transcript №304
  { id: 'CAdqs5VqlAs@923', words: ['Дождаться'] }, // transcript №320
];
