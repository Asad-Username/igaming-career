# Кабинет iGaming Career

GitHub Pages публикует каталог и конструктор CV. Supabase Auth, PostgreSQL и приватный Storage работают в проекте `igaming-career`. Публичный ключ находится в `career-config.json`. Серверные ключи и пароли хранятся в настройках провайдеров.

## Вход и регистрация

- Адрес кабинета и разрешённый адрес возврата через Supabase Auth — `https://asad-username.github.io/igaming-career/career.html`.
- Google OAuth использует идентификатор веб-приложения из Google Cloud. В настройках клиента укажи адрес JavaScript `https://asad-username.github.io` и callback `https://bwnsrztejfsugheuimqe.supabase.co/auth/v1/callback`. Сохрани Client ID и Client Secret в настройках Google в Supabase Auth.
- LinkedIn использует продукт Sign In with LinkedIn using OpenID Connect. Добавь тот же Supabase callback в LinkedIn Developer Portal. Сохрани Client ID и Client Secret в настройках LinkedIn (OIDC) в Supabase Auth.
- Сайт получает список включённых провайдеров из Supabase Auth и активирует соответствующие кнопки автоматически.
- Для публичной регистрации и восстановления пароля настрой SMTP в проекте Supabase. Подтвердив доставку на тестовый адрес, установи `emailDelivery: true` в `career-config.json`. Подтверждение email остаётся включённым.

## Данные

Черновики и файлы доступны только собственному аккаунту. Кабинет хранит PDF, DOCX и TXT по одному файлу каждого формата, до 5 МБ на файл. Импорт текста из документов и изображений работает в браузере.
