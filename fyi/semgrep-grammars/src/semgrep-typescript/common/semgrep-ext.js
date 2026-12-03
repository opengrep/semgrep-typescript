/*
 * A partial tree-sitter grammar object containing the semgrep extensions to the
 * typescript grammar. This way, these extensions can be reused in both the TSX
 * and the TS grammars.
 *
 * Even if we only use one of these parsers to parse patterns, it's simpler to
 * keep the CSTs the same and there's little downside in doing so.
 */
const commaSep1 = (rule) => seq(rule, repeat(seq(',', rule)));
const sepBy1 = (sep, rule) => seq(rule, repeat(seq(sep, rule)));
const flatChoice = (rule) =>
  rule.type === 'CHOICE' ? rule.members.flatMap(flatChoice) : [rule];

module.exports = {
  // `_let_binding` is never scanned. It is valid only after the `let` of a
  // declaration, which tells the scanner not to end the statement there.
  externals: ($, previous) => previous.concat([$._let_binding]),

  // `import(...)` reads both as a call and as a type: as a type query after
  // `typeof`, and as an import type where an expression may also begin, as
  // after `f<` (a type argument or the operand of a comparison) and after `(`
  // in a type (a parenthesised type or, in this grammar, a parameter pattern
  // of a function type). Upstream ranks the call above the type, which settles
  // the reduction of `import(...)` before the tokens that disambiguate it are
  // read: `f<typeof import("m")>()` and `f<import("m").T>()` fail as calls
  // with type arguments, and `(import("m").T)` as a parenthesised type. The
  // conflicts below keep both readings.
  precedences: ($, previous) => previous.filter((group) => !(
    group.length === 2 &&
    group[0].name === 'call_expression' && [
      '_type_query_call_expression',
      '_type_query_call_expression_in_type_annotation',
    ].includes(group[1].name)
  )),

  conflicts: ($, previous) => previous.concat([
    [$.semgrep_expression_ellipsis, $.spread_element],
    [$.semgrep_expression_ellipsis, $.rest_pattern],
    [$.semgrep_expression_ellipsis, $.rest_type],
    [$.semgrep_expression_ellipsis, $.rest_type, $.spread_element, $.rest_pattern],
    [$.semgrep_expression_ellipsis, $.spread_element, $.rest_pattern],
    [$.semgrep_expression_ellipsis, $.semgrep_ellipsis],
    [$.call_expression, $._type_query_call_expression],
    [$.call_expression, $._type_query_call_expression_in_type_annotation],
    // `using [a] = x` assigns to `using[a]`.
    [$.primary_expression, $.using_declaration],
    // `import type from "m"`, or a type-only default import called `from`.
    [$.import_statement, $._import_identifier],
    // `interface as {}` is a declaration, or `interface` cast to a type.
    [$.primary_expression, $.interface_declaration],
    // `<out>x` is a type assertion, `<out>(x) => x` a generic arrow function.
    [$._keyword_type_identifier, $.type_parameter],
    // A keyword after `<(` can be a type, a parameter or an expression, as an
    // identifier can.
    [$.pattern, $._keyword_type_identifier],
    [$.primary_expression, $._keyword_type_identifier],
    [$.arrow_function, $._keyword_type_identifier],
    [$.primary_expression, $.index_type_query],
    [$.pattern, $.index_type_query],
    [$._keyword_type_identifier, $.flow_component_type],
    [$.primary_expression, $.pattern, $._keyword_type_identifier],
    [$.rest_pattern, $._keyword_type_identifier],
    [$._keyword_type_identifier, $.using_declaration],
    [$.primary_expression, $.rest_pattern, $._keyword_type_identifier],
    [$._keyword_type_identifier, $.flow_interface_type],
    [$.primary_expression, $.flow_interface_type],
    // `{ new (x) ... }`: a block with a `new`, or an object with a method.
    [$.new_expression, $._property_name],
    // `x as object.T`
    [$.nested_type_identifier, $.predefined_type, $.type_keyword_nested_identifier],
    [$.nested_type_identifier, $.type_keyword_nested_identifier],
    [$.primary_expression, $.nested_type_identifier, $.type_keyword_nested_identifier],
    // Flow
    [$.conditional_type, $.flow_renders_annotation],
    [$.union_type, $.flow_renders_annotation],
    [$.intersection_type, $.flow_renders_annotation],
    [$._formal_parameter, $.flow_function_type_parameters],
    [$.primary_expression, $.flow_component_type],
    [$.primary_expression, $.decorator_member_expression],
    [$.primary_expression, $.decorator_parenthesized_expression],
    [$.primary_expression, $.decorator_call_expression],
    [$.primary_type, $.flow_maybe_type],
    [$.flow_maybe_type, $.function_type],
    [$.lookup_type, $.flow_maybe_type, $.array_type],
    [$.parenthesized_type, $.flow_function_type_parameters],
    [$.rest_pattern, $.predefined_type],
    [$.rest_pattern, $.literal_type],
    [$.rest_pattern, $.primary_type],
    [$.lexical_declaration, $.primary_type],
    [$.index_type_query, $.function_type],
    [$.rest_pattern, $.rest_type, $.semgrep_expression_ellipsis],
    [$.index_signature, $.flow_variance],
    [$.type, $.function_type],
    [$.arrow_function, $.predefined_type],
    [$.arrow_function, $.primary_type],
  ]),

  rules: {
    program: ($, previous) => choice(
      previous,
      // Used as a semgrep pattern
      $.switch_case,
    ),

    /*
      semgrep metavariables are already valid javascript/typescript
      identifiers so we do nothing for them.
    */

    semgrep_ellipsis: $ => '...',

    /* ellipsis in function parameters
     * e.g. function foo(..., x, ...)
     */
    _formal_parameter: $ => choice(
      $.semgrep_ellipsis,
      $.required_parameter,
      $.optional_parameter,
    ),

    /* This part is copied from the original grammar to add `$.semgrep_ellipsis`
     * as one of the choices. Make sure it is in sync with the original grammar
     * and update it if necessary.
     * TODO: update the original grammar to include an intermediate `class_element`
     * rule so that we can avoid copying and pasting the original rule here.
     *
     * A decorator is an element of its own, so that one may precede every
     * member, and `...` in a pattern; `public_field_definition` carries none
     * of its own.
     */
    class_body: $ => seq(
      '{',
      repeat(choice(
        $.semgrep_ellipsis,
        field('decorator', $.decorator),
        seq($.method_definition, optional($._semicolon)),
        // As it happens for functions, the semicolon insertion should not
        // happen if a block follows the closing paren, because then it's a
        // *definition*, not a declaration. Example:
        //     public foo()
        //     { <--- this brace made the method signature become a definition
        //     }
        // The same rule applies for functions and that's why we use
        // "_function_signature_automatic_semicolon".
        seq($.method_signature, choice($._function_signature_automatic_semicolon, ',')),
        seq(
          choice(
            $.abstract_method_signature,
            $.index_signature,
            $.method_signature,
            $.public_field_definition,
          ),
          choice($._semicolon, ','),
        ),
        $.class_static_block,
        ';',
      )),
      '}',
    ),

/* TODO: restore this when the changes are made in semgrep.
   Remove the XXXXXXX when uncommenting.

   You also need to restore the test file:
     lang/semgrep-grammars/src/semgrep-typescript/tsx/corpus/semgrep-ext.txt
   See the original PR:
     https://github.com/semgrep/ocaml-tree-sitter-semgrep/pull/488

    semgrep_metavar_ellipsis: $ => /\$\.\.\.[A-Z_][A-Z_0-9]*XXXXXXX/,
/*
    /* In the expression context, there are LR(1) conflicts with spread and
     * rest. I (nmote) don't think that these are true ambiguities, but just in
     * case we'll declare conflicts and set this to low dynamic precedence so as
     * to avoid incorrectly parsing target programs. */
    semgrep_expression_ellipsis: $ => prec.dynamic(-1337, '...'),

    primary_expression: ($, previous) => choice(
      previous,
      $.semgrep_expression_ellipsis,
    ),

/* TODO: restore this when the changes are made in semgrep.
    _jsx_attribute: ($, previous) => choice(
      previous,
      $.semgrep_ellipsis,
      $.semgrep_metavar_ellipsis
    ),
*/
    // Upstream's alternatives come first, restated with a dynamic precedence
    // on the type arguments of a call. `f<(x: A) => B<C>>(y)` also reads as
    // `f < ((x: A) => B < (C >> (y)))`; without it the two readings tie, and
    // tree-sitter breaks the tie by symbol numbers, which the overlay shifts.
    // TypeScript reads a call.
    //
    // A tagged template takes type arguments (sql<number>`...`). It has the
    // precedence of a call with type arguments, which the parser tells apart
    // from comparisons through the declared conflicts.
    call_expression: $ => choice(
      choice(
        prec('call', seq(
          field('function', choice($.expression, $.import)),
          field('type_arguments', optional(prec.dynamic(1, $.type_arguments))),
          field('arguments', $.arguments),
        )),
        prec('template_call', seq(
          field('function', choice($.primary_expression, $.new_expression)),
          field('arguments', $.template_string),
        )),
        prec('member', seq(
          field('function', $.primary_expression),
          '?.',
          field('type_arguments', optional($.type_arguments)),
          field('arguments', $.arguments),
        )),
      ),
      prec('call', seq(
        field('function', $.expression),
        field('type_arguments', $.type_arguments),
        field('arguments', $.template_string),
      )),
    ),

    // JSX text may contain an `&` that starts no character reference
    // (`Tom & Jerry`), and a `>` (`A -> B`), which JSX parsers accept; the
    // scanner stops at both.
    _jsx_child: ($, previous) => choice(
      previous,
      alias('&', $.jsx_text),
      alias('>', $.jsx_text),
    ),

    // A decimal reference has up to 7 digits (U+10FFFF is 1114111).
    html_character_reference: _ =>
      /&(#([xX][0-9a-fA-F]{1,6}|[0-9]{1,7})|[A-Za-z]{1,30});/,

    // A JSX attribute string ends at its quote only; an `&` that starts no
    // reference (`href="?a=1&b=2"`, `"&"`) is text.
    unescaped_double_jsx_string_fragment: _ =>
      token.immediate(prec(1, /[^"]+/)),
    unescaped_single_jsx_string_fragment: _ =>
      token.immediate(prec(1, /[^']+/)),

    // Variance annotations (TypeScript 4.7). `out` is not a reserved word,
    // so `<out>` is a type parameter that carries the identifier `out`.
    type_parameter: $ => seq(
      optional($.flow_variance),
      optional('const'),
      optional('in'),
      choice(
        seq('out', field('name', $._type_identifier)),
        field('name', choice(
          $._type_identifier,
          alias('out', $.type_identifier),
        )),
      ),
      field('constraint', optional($.constraint)),
      field('value', optional($.default_type)),
    ),

    // `export type * from` and `export type * as ns from` (TypeScript 5.0),
    // and import attributes on a re-export, `export * from "m" with {...}`.
    export_statement: ($, previous) => choice(
      previous,
      seq(
        'export',
        'type',
        choice('*', $.namespace_export),
        $._from_clause,
        optional($.import_attribute),
        $._semicolon,
      ),
      seq(
        'export',
        'type',
        $.export_clause,
        $._from_clause,
        $.import_attribute,
        $._semicolon,
      ),
      seq(
        'export',
        choice(
          seq('*', $._from_clause),
          seq($.namespace_export, $._from_clause),
          seq($.export_clause, $._from_clause),
        ),
        $.import_attribute,
        $._semicolon,
      ),
    ),

    // `import { type as }` and `import { type as as x }` import the export
    // `as` as a type, and `import { type as as }` imports the export `type`
    // under the name `as`. After `type` the lexer returns `as` as the keyword,
    // so the keyword stands for the name.
    import_specifier: ($, previous) => choice(
      previous,
      seq(
        choice('type', 'typeof'),
        field('name', alias('as', $.identifier)),
        optional(seq(
          'as',
          field('alias', choice($._import_identifier, alias('as', $.identifier))),
        )),
      ),
      seq(
        field('name', alias('type', $.identifier)),
        'as',
        field('alias', alias('as', $.identifier)),
      ),
    ),

    // `export { type }`, `export { type as x }` and `export { type as as }`
    // export the binding `type`, which the lexer returns as the keyword; with
    // that reading open, `as` after `type` is the keyword too, so `export
    // { type as }` and `export { type as as x }` need the keyword as the name,
    // as in import_specifier.
    export_specifier: ($, previous) => choice(
      previous,
      seq(
        field('name', alias('type', $.identifier)),
        optional(seq(
          'as',
          field('alias', choice($._module_export_name, alias('as', $.identifier))),
        )),
      ),
      seq(
        choice('type', 'typeof'),
        field('name', alias('as', $.identifier)),
        optional(seq(
          'as',
          field('alias', choice($._module_export_name, alias('as', $.identifier))),
        )),
      ),
    ),

    // `using`, Flow's `opaque`, `component` and `hook`, the class member
    // modifiers `accessor` and `abstract`, and `unique` remain identifiers
    // elsewhere, as in `accessor: number` and `abstract;`. Upstream's `new` is
    // left out: it is a reserved word, and the scanner inserts a semicolon after
    // an identifier at the end of a line, which breaks `new\n  Foo()`.
    _reserved_identifier: (_, previous) => choice(
      ...flatChoice(previous).filter((rule) => rule.value !== 'new'),
      'accessor',
      'abstract',
      'using',
      'opaque',
      'component',
      'hook',
      'unique',
      'unknown',
      'never',
      'keyof',
      'infer',
      'out',
      'interface',
    ),

    // Words that the grammar makes keywords where an identifier is valid too.
    // After a `<` both a type and an expression can follow, so the lexer
    // returns the keyword, and it stands for the name.
    _keyword_type_identifier: _ => choice(
      'component',
      'unique',
      'accessor',
      'using',
      'opaque',
      'hook',
      'out',
      'interface',
    ),

    // `import type from from "m"`: after `type` the lexer returns the keyword.
    // Not in `_import_identifier`, which would make `from` a keyword in
    // `import { from as f } from "m"` too.
    import_clause: ($, previous) => choice(
      previous,
      seq(
        alias('from', $.identifier),
        optional(seq(',', choice($.namespace_import, $.named_imports))),
      ),
    ),

    tuple_parameter: $ => seq(
      field('name', choice(
        $.identifier,
        $.rest_pattern,
        alias($._keyword_type_identifier, $.identifier),
      )),
      field('type', $.type_annotation),
    ),

    optional_tuple_parameter: $ => seq(
      field('name', choice(
        $.identifier,
        alias($._keyword_type_identifier, $.identifier),
      )),
      '?',
      field('type', $.type_annotation),
    ),

    extends_type_clause: $ => seq(
      'extends',
      commaSep1(field('type', choice(
        $._type_identifier,
        $.nested_type_identifier,
        $.generic_type,
        alias($._keyword_type_identifier, $.type_identifier),
        alias('object', $.type_identifier),
      ))),
    ),

    // A comparison reads `a < b > -1`; TypeScript takes type arguments there
    // only when no expression can follow.
    instantiation_expression: ($, previous) => prec.dynamic(-1, previous),

    lexical_declaration: $ => seq(
      field('kind', choice(seq('let', optional($._let_binding)), 'const')),
      commaSep1($.variable_declarator),
      $._semicolon,
    ),

    // `let as = 1`: `let` can be an expression, so the lexer returns the
    // operator after it, and the operator stands for the name.
    variable_declarator: ($, previous) => choice(
      previous,
      seq(
        field('name', alias(choice('as', 'satisfies', 'of'), $.identifier)),
        field('type', optional($.type_annotation)),
        optional($._initializer),
      ),
    ),

    // `interface as {}`: `interface` can be an expression, so the lexer returns
    // the operator after it.
    interface_declaration: $ => seq(
      'interface',
      field('name', choice(
        $._type_identifier,
        prec.dynamic(1, alias(choice('as', 'satisfies'), $.type_identifier)),
      )),
      field('type_parameters', optional($.type_parameters)),
      optional($.extends_type_clause),
      field('body', alias($.object_type, $.interface_body)),
    ),

    // `[hook in T]`: the keyword stands for the name.
    mapped_type_clause: $ => seq(
      field('name', choice(
        $._type_identifier,
        alias($._reserved_identifier, $.type_identifier),
      )),
      'in',
      field('type', $.type),
      optional(seq('as', field('alias', $.type))),
    ),

    // `import from = a.b`
    import_alias: $ => seq(
      'import',
      choice($.identifier, alias('from', $.identifier)),
      '=',
      choice($.identifier, $.nested_identifier),
      $._semicolon,
    ),

    declaration: ($, previous) => choice(
      previous,
      $.using_declaration,
      $.flow_opaque_type_declaration,
      $.flow_component_declaration,
      $.flow_hook_declaration,
    ),

    // `using x = e` and `await using x = e` (explicit resource management),
    // as in tree-sitter-javascript 0.25. Upstream TypeScript reads `using`
    // as a prefix of any assignment instead, which turns `using.x = 1` into
    // a declaration.
    using_declaration: $ => seq(
      field('kind', choice('using', seq('await', 'using'))),
      commaSep1($.variable_declarator),
      $._semicolon,
    ),

    assignment_expression: $ => prec.right('assign', seq(
      field('left', choice($.parenthesized_expression, $._lhs_expression)),
      '=',
      field('right', $.expression),
    )),

    // `for (using x = e; ...)` and `for (await using x = e; ...)`
    for_statement: $ => seq(
      'for',
      '(',
      choice(
        field('initializer', choice(
          $.lexical_declaration,
          $.variable_declaration,
          $.using_declaration,
        )),
        seq(field('initializer', $._expressions), ';'),
        field('initializer', $.empty_statement),
      ),
      field('condition', choice(
        seq($._expressions, ';'),
        $.empty_statement,
      )),
      field('increment', optional($._expressions)),
      ')',
      field('body', $.statement),
    ),

    // `for (using x of xs)` and `for (await using x of xs)`. A `using`
    // binding is an identifier: `for (using[a] of xs)` assigns to `using[a]`.
    _for_header: $ => seq(
      '(',
      choice(
        field('left', choice(
          $._lhs_expression,
          $.parenthesized_expression,
        )),
        seq(
          field('kind', 'var'),
          field('left', choice(
            $.identifier,
            $._destructuring_pattern,
            alias(choice('as', 'satisfies', 'of'), $.identifier),
          )),
          optional($._initializer),
        ),
        seq(
          field('kind', choice('let', 'const')),
          field('left', choice(
            $.identifier,
            $._destructuring_pattern,
            alias(choice('as', 'satisfies', 'of'), $.identifier),
          )),
          optional($._automatic_semicolon),
        ),
        seq(
          field('kind', choice('using', seq('await', 'using'))),
          field('left', $.identifier),
          optional($._automatic_semicolon),
        ),
      ),
      field('operator', choice('in', 'of')),
      field('right', $._expressions),
      ')',
    ),

    // Flow, the type dialect of JavaScript files. Its syntax is accepted
    // next to TypeScript's; each form below is invalid TypeScript.

    // `declare export ...`, `declare component ...`, `declare hook ...`
    ambient_declaration: ($, previous) => choice(
      previous,
      seq(
        'declare',
        choice(
          seq(
            'export',
            choice(
              $.declaration,
              seq(
                'default',
                choice($.declaration, seq($.type, $._semicolon)),
              ),
              $.flow_component_signature,
              $.flow_hook_signature,
            ),
          ),
          $.flow_component_signature,
          $.flow_hook_signature,
        ),
      ),
    ),

    // `opaque type T: Super = U`; a declared one has no `= U`.
    flow_opaque_type_declaration: $ => seq(
      'opaque',
      'type',
      field('name', $._type_identifier),
      field('type_parameters', optional($.type_parameters)),
      optional(seq(':', field('supertype', $.type))),
      optional(seq('=', field('value', $.type))),
      $._semicolon,
    ),

    flow_component_declaration: $ => seq(
      'component',
      field('name', $.identifier),
      field('type_parameters', optional($.type_parameters)),
      field('parameters', $.flow_component_parameters),
      optional($.flow_renders_annotation),
      field('body', $.statement_block),
    ),

    flow_component_signature: $ => seq(
      'component',
      field('name', $.identifier),
      field('type_parameters', optional($.type_parameters)),
      field('parameters', $.flow_component_parameters),
      optional($.flow_renders_annotation),
      $._semicolon,
    ),

    flow_component_parameters: $ => seq(
      '(',
      optional(seq(
        commaSep1(choice(
          $.flow_component_parameter,
          $.flow_component_rest_parameter,
        )),
        optional(','),
      )),
      ')',
    ),

    // `name: T`, `name as local: T`, `'data-x' as local: T`, with an optional
    // `?` and default value
    flow_component_parameter: $ => seq(
      field('name', choice(
        $.identifier,
        alias($._reserved_identifier, $.identifier),
        $.string,
      )),
      optional(seq(
        'as',
        field('local', choice($.identifier, $._destructuring_pattern)),
      )),
      optional('?'),
      field('type', optional($.type_annotation)),
      optional($._initializer),
    ),

    flow_component_rest_parameter: $ => seq(
      '...',
      field('pattern', choice($.identifier, $._destructuring_pattern)),
      field('type', optional($.type_annotation)),
    ),

    flow_renders_annotation: $ => seq(
      choice('renders', 'renders?', 'renders*'),
      $.type,
    ),

    flow_hook_declaration: $ => seq(
      'hook',
      field('name', $.identifier),
      $._call_signature,
      field('body', $.statement_block),
    ),

    flow_hook_signature: $ => seq(
      'hook',
      field('name', $.identifier),
      $._call_signature,
      $._semicolon,
    ),

    // `{a: T, ...}` (inexact) and `{...A, b: U}` (spread)
    object_type: $ => seq(
      choice('{', '{|'),
      optional(seq(
        optional(choice(',', ';')),
        sepBy1(
          choice(',', $._semicolon),
          choice(
            $.export_statement,
            $.property_signature,
            $.call_signature,
            $.construct_signature,
            $.index_signature,
            $.method_signature,
            $.flow_object_type_spread,
          ),
        ),
        optional(choice(',', $._semicolon)),
      )),
      choice('}', '|}'),
    ),

    flow_object_type_spread: $ => seq('...', optional($.type)),

    // `+x: T` (covariant) and `-x: T` (contravariant)
    flow_variance: _ => choice('+', '-'),

    property_signature: $ => seq(
      optional($.accessibility_modifier),
      optional('static'),
      optional($.override_modifier),
      optional('readonly'),
      optional($.flow_variance),
      field('name', $._property_name),
      optional('?'),
      field('type', optional($.type_annotation)),
    ),

    index_signature: $ => seq(
      optional(choice(
        seq(
          field('sign', optional(choice('-', '+'))),
          'readonly',
        ),
        $.flow_variance,
      )),
      '[',
      choice(
        seq(
          field('name', choice(
            $.identifier,
            alias($._reserved_identifier, $.identifier),
          )),
          ':',
          field('index_type', $.type),
        ),
        $.mapped_type_clause,
      ),
      ']',
      field('type', choice(
        $.type_annotation,
        $.omitting_type_annotation,
        $.adding_type_annotation,
        $.opting_type_annotation,
      )),
    ),

    // `T => U`, and `(T, U) => V` whose parameters carry no names. Their
    // dynamic precedence keeps the TypeScript reading of `(x): T => e` and
    // `(x) => void`; it outweighs the -1 that every pattern carries. A
    // predefined type alone in a parameter list, as in `(string) => void`,
    // takes Flow's reading, a parameter of that type: upstream reads
    // `(string` as the start of a parenthesised type and rejects the arrow.
    function_type: ($, previous) => choice(
      previous,
      prec.dynamic(-1000, seq(
        field('parameter', $.primary_type),
        '=>',
        field('return_type', $.type),
      )),
      prec.dynamic(-1000, prec.right(seq(
        field('type_parameters', optional($.type_parameters)),
        field('parameters', $.flow_function_type_parameters),
        '=>',
        field('return_type', $.type),
      ))),
    ),

    // Each parameter is a type, or carries a name as in TypeScript.
    flow_function_type_parameters: $ => seq(
      '(',
      commaSep1(choice(
        $.type,
        $.rest_type,
        $.required_parameter,
        $.optional_parameter,
      )),
      optional(','),
      ')',
    ),

    // `?T` and `?() => T`. Upstream's right associativity is dropped: after
    // `(x): ?T` it took the `=>` for a Flow function type before the arrow
    // function's reading was tried. The dynamic precedence keeps `?T[]` as
    // `?(T[])`, which the associativity used to decide.
    flow_maybe_type: $ => choice(
      seq('?', $.primary_type),
      prec.dynamic(1, seq('?', $.array_type)),
      prec.right(seq(
        '?',
        field('type_parameters', optional($.type_parameters)),
        field('parameters', choice(
          $.formal_parameters,
          $.flow_function_type_parameters,
        )),
        '=>',
        field('return_type', $.type),
      )),
    ),

    // `@@iterator` and `@@asyncIterator`, Flow's names of the well-known
    // symbols in declarations
    _property_name: ($, previous) => choice(
      previous,
      $.flow_symbol_name,
      alias('new', $.property_identifier),
    ),

    flow_symbol_name: _ => /@@[a-zA-Z_$][a-zA-Z0-9_$]*/,

    // `accessor` after `static`, `override` or `abstract`, and `+x: T` on
    // class fields, as in Flow library declarations. Each form is a fixed
    // sequence: the same modifiers as independent optional elements, each of
    // which can also be a field name, make the parse table too large to
    // generate.
    public_field_definition: $ => seq(
      optional(choice(
        seq('declare', optional($.accessibility_modifier)),
        seq($.accessibility_modifier, optional('declare')),
      )),
      choice(
        seq(optional('static'), optional($.override_modifier), optional('readonly')),
        seq(optional('abstract'), optional('readonly')),
        seq(optional('readonly'), optional('abstract')),
        optional('accessor'),
        seq('static', 'accessor'),
        seq($.override_modifier, 'accessor'),
        seq('abstract', 'accessor'),
        seq(optional('static'), $.flow_variance),
      ),
      field('name', $._property_name),
      optional(choice('?', '!')),
      field('type', optional($.type_annotation)),
      optional($._initializer),
    ),

    // `import("m").T` and `import("m")` are primary types, so that they take
    // `[]` and `[K]` (`import("m").T[]`); upstream lists them under `type`.
    type: $ => choice(
      $.primary_type,
      $.function_type,
      $.readonly_type,
      $.constructor_type,
      $.infer_type,
    ),

    // `component(...props: P)` (the type of a component), `interface {...}`
    // and `interface extends A {...}` (inline interface types). `component`
    // is lexed as a keyword in a type, so it is listed as a type name too.
    primary_type: ($, previous) => choice(
      previous,
      $.flow_component_type,
      $.flow_interface_type,
      alias($._keyword_type_identifier, $.type_identifier),
      prec(-1, alias($._type_query_member_expression_in_type_annotation, $.member_expression)),
      prec(-1, alias($._type_query_call_expression_in_type_annotation, $.call_expression)),
    ),

    // TypeScript scans `&&` and `||` as single tokens, and neither occurs in a
    // type. In a type, tree-sitter lexes each as a binary operator followed by
    // a leading one (as in `type T = | A | B`), so `a < b.c && d > (e)` also
    // reads as a call with the type argument `b.c & (& d)`. The leading
    // operator's dynamic precedence of -1000 outweighs the +1 of the type
    // arguments of a call and the -1 of each instantiation expression, so the
    // parser selects the comparisons, except in `@(...)`, where an expression
    // also carries -1000. An expression cannot begin with `|` or `&`, so at the
    // start of a type a leading operator has no expression reading to compete
    // with.
    union_type: $ => prec.left(seq(choice($.type, prec.dynamic(-1000, blank())), '|', $.type)),
    intersection_type: $ => prec.left(seq(choice($.type, prec.dynamic(-1000, blank())), '&', $.type)),

    // `x is component`: as upstream lists the predefined types, `component`
    // is listed because a type predicate is lexed as a type.
    type_predicate: $ => seq(
      field('name', choice(
        $.identifier,
        $.this,
        alias($.predefined_type, $.identifier),
        alias($._keyword_type_identifier, $.identifier),
      )),
      'is',
      field('type', $.type),
    ),

    asserts: $ => seq(
      'asserts',
      choice(
        $.type_predicate,
        $.identifier,
        $.this,
        alias($._keyword_type_identifier, $.identifier),
      ),
    ),

    flow_component_type: $ => seq(
      'component',
      field('parameters', $.flow_component_parameters),
      optional($.flow_renders_annotation),
    ),

    flow_interface_type: $ => seq(
      'interface',
      optional($.extends_type_clause),
      field('body', $.object_type),
    ),

    // `component.T` and `component.a.T`; likewise `unique` and `object`.
    nested_type_identifier: $ => prec('member', seq(
      field('module', choice(
        $.identifier,
        $.nested_identifier,
        alias($._keyword_type_identifier, $.identifier),
        alias('object', $.identifier),
        alias($.type_keyword_nested_identifier, $.nested_identifier),
      )),
      '.',
      field('name', $._type_identifier),
    )),

    // Apart from `nested_identifier`, which also reads JSX element names: in
    // `<object>`, `object` would lex as this keyword.
    type_keyword_nested_identifier: $ => prec('member', seq(
      field('object', choice(
        alias($._keyword_type_identifier, $.identifier),
        alias('object', $.identifier),
        alias($.type_keyword_nested_identifier, $.member_expression),
      )),
      '.',
      field('property', alias($.identifier, $.property_identifier)),
    )),

    // `Map<>`: empty type arguments, inferred by Flow. `import("m").T<U>`
    // and `import("m")<U>`: an import type takes type arguments.
    generic_type: ($, previous) => choice(
      previous,
      prec('call', seq(
        field('name', choice($._type_identifier, $.nested_type_identifier)),
        field('type_arguments', $.flow_empty_type_arguments),
      )),
      prec('call', seq(
        field('name', alias($._keyword_type_identifier, $.type_identifier)),
        field('type_arguments', $.type_arguments),
      )),
      prec('call', seq(
        field('name', choice(
          alias($._type_query_member_expression_in_type_annotation, $.member_expression),
          alias($._type_query_call_expression_in_type_annotation, $.call_expression),
        )),
        field('type_arguments', $.type_arguments),
      )),
    ),

    flow_empty_type_arguments: _ => seq('<', '>'),

    // `@(expression)`: a decorator may be any parenthesised expression
    // (TypeScript 5)
    decorator_parenthesized_expression: $ => seq(
      '(',
      choice(
        $.identifier,
        alias($.decorator_member_expression, $.member_expression),
        alias($.decorator_call_expression, $.call_expression),
        prec.dynamic(-1000, $.expression),
      ),
      ')',
    ),

    // `function f(x): boolean %checks { ... }` and the declared form with
    // `%checks(e)`
    _call_signature: $ => seq(
      field('type_parameters', optional($.type_parameters)),
      field('parameters', $.formal_parameters),
      field('return_type', optional(choice(
        $.type_annotation,
        $.asserts_annotation,
        $.type_predicate_annotation,
        $.flow_predicate_annotation,
      ))),
    ),

    flow_predicate_annotation: $ => seq(
      ':',
      optional($.type),
      '%checks',
      optional($.parenthesized_expression),
    ),
  }
}
