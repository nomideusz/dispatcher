UserInfo.current_user_id = 1
kb = KnowledgeBase.first || KnowledgeBase.create!(iconset: 'FontAwesome', color_highlight: '#38ae6a', color_header: '#f9fafb', color_header_link: 'hsl(206,8%,50%)', homepage_layout: 'grid', category_layout: 'grid', active: true,
  kb_locales_attributes: [{ system_locale_id: Locale.find_by(locale: 'en-us').id, primary: true }])
loc = kb.kb_locales.first
cat = kb.categories.first || KnowledgeBase::Category.create!(knowledge_base: kb, category_icon: 'f115', translations_attributes: [{ title: 'Canary', kb_locale: loc }])
ans = KnowledgeBase::Answer.create!(category: cat, translations_attributes: [{ title: 'UPGRADE-CANARY answer', kb_locale: loc, content_attributes: { body: '<p><strong>quokkacanary</strong> answer body</p>' } }])
ans.update!(published_at: Time.zone.now - 1.minute)
puts "KB #{kb.id} answer #{ans.id} translations #{KnowledgeBase::Answer::Translation.count}"
