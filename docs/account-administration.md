# 账号与公共资料管理

服务只保存密码的随机盐和 scrypt 哈希。首次安装时，使用 `read -rs -p "管理员初始密码: " admin_input; printf "%s" "$admin_input" | node scripts/init-admin.mjs; unset admin_input` 初始化 `admin`，然后启动服务。密码只经标准输入传入，不写入配置、日志或初始密码文件。已存在的管理员密码不会被覆盖。

在左下角打开账号设置，可修改昵称、头像和密码。管理员可打开管理面板停用或启用用户、设置临时密码，或在公共资料库发布 CSV 单词本与 ZIP 题包；游客和登录用户均可导入使用。停用或重置密码会撤销用户的已有会话。移除公共资料不会删除用户已经导入的副本。

邮箱注册和自助找回通过根目录 `config.yaml` 配置 `smtp.host`、`port`、`secure`、`user` 和 `pass`（SMTP 授权码）。首次启动会自动从 `config.example.yaml` 创建配置文件，配置后重启服务生效。QQ 邮箱只需填写 `user` 和 `pass`，`from` 留空即可。实际配置文件不会提交到 Git。仍兼容原有 Resend 环境变量。未配置时保留用户名注册，忘记密码的用户可由管理员重设临时密码。建议使用 HTTPS，并将 `LEXISTEP_ORIGIN` 设置为用户实际访问的 HTTPS 来源。
