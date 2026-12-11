!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "安装 MindCode（未签名内测版）"
  !define MUI_WELCOMEPAGE_TEXT "此安装包未进行代码签名，仅用于内部测试。Windows SmartScreen 可能提示“未知发布者”，请先核对随包提供的 SHA256 后再运行。"
  !insertmacro MUI_PAGE_WELCOME
!macroend
