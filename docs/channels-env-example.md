# XYX Bot IM channels — environment variables example

Copy the values you need into your real environment. Never commit real secrets.
Presence of the ID enables the channel.

```ini
# XYX Bot IM channels — copy values into your real environment.
# Never commit real secrets. Presence of the ID enables the channel.

# Feishu （飞书企业自建应用，机器人能力 + 长连接事件）
XYX_FEISHU_APP_ID=
XYX_FEISHU_APP_SECRET=
# Optional: default Bot / reachable Bots. Sender allowlist is DEFAULT-DENY:
# unset/empty = every external sender ignored; list sender ids, or '*' to explicitly admit all
# XYX_FEISHU_DEFAULT_BOT=chief
# XYX_FEISHU_ALLOWED_BOTS=chief,ops,sales,support
# XYX_FEISHU_ALLOW_SENDERS=ou_xxx,ou_yyy

# WeCom （企业微信智能机器人，长连接 API 模式）
XYX_WECOM_BOT_ID=
XYX_WECOM_SECRET=
# Defaults: default support, reachable support,sales,ops (chief excluded)
# XYX_WECOM_DEFAULT_BOT=support
# XYX_WECOM_ALLOWED_BOTS=support,sales,ops
# XYX_WECOM_ALLOW_SENDERS=

# WeCom 微信客服 kf （外部微信客户导购；需公网 HTTPS 回调，见 docs/channels-kf-guide.md)
XYX_KF_CORP_ID=
XYX_KF_SECRET=
XYX_KF_TOKEN=
XYX_KF_ENCODING_AES_KEY=
# Optional: 指定客服账号 / 回调端口路径 / 转人工指定接待人员 userid / 欢迎语
# XYX_KF_OPEN_KFID=wkxxxxxxxx
# XYX_KF_PORT=8787
# XYX_KF_HOST=127.0.0.1  # loopback default; set explicitly only behind your HTTPS reverse proxy
# XYX_KF_ALLOW_SENDERS=*  # default-deny; '*' = owner explicitly admits any customer
# XYX_KF_PATH=/xyx-kf-callback
# XYX_KF_SERVICER_USERID=
# XYX_KF_WELCOME_TEXT=您好，我是店里的AI导购，想看什么品类？
# 产品库灌装：JSON/CSV/Markdown 表格文件路径（不填用演示店16 SKU演示数据）
# XYX_KF_CATALOG_PATH=C:\xyx\产品表.csv
# XYX_KF_SHOP_NAME=
# XYX_KF_CURSOR_FILE=C:\xyx\kf-cursor.txt
# Defaults: default support（小服）, reachable support,sales（小销）; chief excluded
# XYX_KF_DEFAULT_BOT=support
# XYX_KF_ALLOWED_BOTS=support,sales
```
