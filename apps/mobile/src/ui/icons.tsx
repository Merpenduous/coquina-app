// The Flutter app's own icons: the Material Icons font Flutter ships (flutter/bin/cache/artifacts/material_fonts/
// materialicons-regular.otf, Apache 2.0, licence beside it in assets/fonts), with the names and codepoints of Flutter's
// Icons.* table (packages/flutter/lib/src/material/icons.dart). Todd (2026-11-30): "I don't even like the icons that
// got added by React", so every glyph here is the one the Flutter screen draws, named as Flutter names it.
// To add one: take its codepoint from icons.dart (static const IconData <name> = IconData(0x...)).
import createIconSet from '@expo/vector-icons/createIconSet';

const GLYPHS = {
  add_rounded: 62775,
  add_shopping_cart_rounded: 62776,
  alarm_on_rounded: 62802,
  arrow_back_rounded: 62834,
  arrow_forward_rounded: 62842,
  check_circle_rounded: 63029,
  delete_forever_rounded: 63125,
  delete_outline_rounded: 63126,
  flag_outlined: 61563,
  groups_rounded: 63432,
  history_rounded: 63471,
  home_rounded: 63477,
  insights_rounded: 63520,
  lightbulb_outline_rounded: 63572,
  local_shipping_rounded: 63615,
  more_vert_rounded: 63708,
  play_arrow_rounded: 983200,
  refresh_rounded: 983273,
  sort_rounded: 983464,
  sticky_note_2_outlined: 62440,
  storefront_rounded: 983521,
  swap_vert_rounded: 983548,
  timer_rounded: 983612,
  sell_outlined: 62291,
  thumb_up_alt_outlined: 62526,
  thumb_down_alt_outlined: 62523,
  arrow_drop_down_rounded: 62839,
  auto_fix_high_rounded: 62872,
  calendar_month_outlined: 984351,
  calendar_month_rounded: 984776,
  camera_alt_rounded: 62987,
  check_rounded: 63030,
  chevron_left_rounded: 63034,
  expand_less_rounded: 63263,
  expand_more_rounded: 63264,
  chevron_right_rounded: 63035,
  folder_rounded: 63358,
  auto_awesome_rounded: 62870,
  close_rounded: 63047,
  delete_sweep_rounded: 63128,
  favorite_border_rounded: 63287,
  favorite_rounded: 63288,
  group_outlined: 61657,
  group_rounded: 63430,
  ios_share_rounded: 63526,
  kitchen_outlined: 61769,
  kitchen_rounded: 63543,
  menu_book_outlined: 61890,
  menu_book_rounded: 63668,
  mic_none_rounded: 63675,
  mic_rounded: 63677,
  shopping_cart_rounded: 983409,
  undo_rounded: 983649,
  person_rounded: 983153,
  qr_code_scanner_rounded: 983244,
  remove_rounded: 983281,
  schedule_rounded: 983339,
  search_rounded: 983357,
  sentiment_dissatisfied_rounded: 983373,
  sentiment_neutral_rounded: 983374,
  sentiment_satisfied_rounded: 983376,
  sentiment_very_dissatisfied_rounded: 983377,
  sentiment_very_satisfied_rounded: 983378,
  settings_outlined: 62318,
  shopping_basket_outlined: 62334,
  shopping_basket_rounded: 983408,
  soup_kitchen_rounded: 983937,
  star_rounded: 983508,
  tune_rounded: 983640,
} as const;

export type IconName = keyof typeof GLYPHS;

const FlutterIcons = createIconSet(GLYPHS, 'FlutterMaterialIcons', require('../../assets/fonts/flutter-material-icons.otf'));

export function Icon({ name, size = 24, color, label }: { name: IconName; size?: number; color: string; label?: string }) {
  return (
    <FlutterIcons
      name={name}
      size={size}
      color={color}
      accessibilityLabel={label}
      accessibilityElementsHidden={label === undefined}
      importantForAccessibility={label === undefined ? 'no-hide-descendants' : 'auto'}
    />
  );
}
