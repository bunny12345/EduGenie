import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_math_fork/flutter_math.dart';
import 'package:markdown/markdown.dart' as md;

class _MathBuilder extends MarkdownElementBuilder {
  _MathBuilder(this.style);

  final TextStyle style;

  @override
  Widget visitElementAfterWithContext(
    BuildContext context,
    md.Element element,
    TextStyle? preferredStyle,
    TextStyle? parentStyle,
  ) {
    final formula = element.textContent;
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Math.tex(
        formula,
        mathStyle: element.attributes['MathStyle'] == 'display' ? MathStyle.display : MathStyle.text,
        textStyle: style,
        onErrorFallback: (_) {
          debugPrint('Could not render a tutor math expression.');
          return Text(formula, style: style);
        },
      ),
    );
  }
}

class _MathInlineSyntax extends md.InlineSyntax {
  _MathInlineSyntax()
      : super(r'\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$');

  @override
  bool onMatch(md.InlineParser parser, Match match) {
    final formula = match[1] ?? match[2] ?? match[3] ?? match[4]!;
    final node = md.Element.text('latex', formula);
    node.attributes['MathStyle'] = match[2] != null || match[3] != null ? 'display' : 'text';
    parser.addNode(node);
    return true;
  }
}

class _MathBlockSyntax extends md.BlockSyntax {
  @override
  RegExp get pattern => RegExp(r'^\s*(\\\[|\$\$)\s*$');

  @override
  bool canParse(md.BlockParser parser) {
    final match = pattern.firstMatch(parser.current.content);
    if (match == null) return false;
    final close = match[1] == r'\[' ? r'\]' : r'$$';
    for (var offset = 1; parser.peek(offset) != null; offset++) {
      if (parser.peek(offset)!.content.trim() == close) return true;
    }
    return false;
  }

  @override
  md.Node parse(md.BlockParser parser) {
    final close = parser.current.content.trim() == r'\[' ? r'\]' : r'$$';
    parser.advance();
    final lines = <String>[];
    while (!parser.isDone && parser.current.content.trim() != close) {
      lines.add(parser.current.content);
      parser.advance();
    }
    parser.advance();
    final node = md.Element.text('latex', lines.join('\n').trim());
    node.attributes['MathStyle'] = 'display';
    return md.Element('p', [node]);
  }
}

class TutorMessage extends StatelessWidget {
  const TutorMessage({super.key, required this.text, required this.style});

  final String text;
  final TextStyle style;

  @override
  Widget build(BuildContext context) {
    final theme = MarkdownStyleSheet.fromTheme(Theme.of(context));
    final heading = style.copyWith(fontWeight: FontWeight.bold);
    return MarkdownBody(
      data: text,
      styleSheet: theme.copyWith(
        p: style,
        h1: heading.copyWith(fontSize: (style.fontSize ?? 14) * 1.3),
        h2: heading.copyWith(fontSize: (style.fontSize ?? 14) * 1.2),
        h3: heading.copyWith(fontSize: (style.fontSize ?? 14) * 1.1),
        h4: heading,
        h5: heading,
        h6: heading,
        strong: heading,
        em: style.copyWith(fontStyle: FontStyle.italic),
        blockquote: style,
        code: style.copyWith(fontFamily: 'monospace', backgroundColor: const Color(0x33FFFFFF)),
        a: style.copyWith(decoration: TextDecoration.underline),
        listBullet: style,
        blockSpacing: 8,
      ),
      builders: {'latex': _MathBuilder(style)},
      extensionSet: md.ExtensionSet(
        [_MathBlockSyntax(), ...md.ExtensionSet.commonMark.blockSyntaxes],
        [_MathInlineSyntax(), ...md.ExtensionSet.commonMark.inlineSyntaxes],
      ),
    );
  }
}
