//! Recursive-descent OpenSCAD parser.

use crate::ast::*;
use crate::lexer::{lex, Kw, Tok, Token};
use crate::Diagnostic;
use std::rc::Rc;

pub struct Parser<'s> {
    src: &'s str,
    toks: Vec<Token>,
    i: usize,
}

type PResult<T> = Result<T, Diagnostic>;

pub fn parse(src: &str) -> PResult<Vec<Stmt>> {
    let mut p = Parser {
        src,
        toks: lex(src)?,
        i: 0,
    };
    let mut out = Vec::new();
    while !p.at_eof() {
        out.push(p.statement()?);
    }
    Ok(out)
}

impl<'s> Parser<'s> {
    fn peek(&self) -> &Tok {
        &self.toks[self.i].tok
    }
    fn peek_at(&self, k: usize) -> &Tok {
        &self.toks[(self.i + k).min(self.toks.len() - 1)].tok
    }
    fn pos(&self) -> usize {
        self.toks[self.i].pos
    }
    fn at_eof(&self) -> bool {
        matches!(self.peek(), Tok::Eof)
    }
    fn bump(&mut self) -> Tok {
        let t = self.toks[self.i].tok.clone();
        if self.i + 1 < self.toks.len() {
            self.i += 1;
        }
        t
    }
    fn is_sym(&self, s: &str) -> bool {
        matches!(self.peek(), Tok::Sym(x) if *x == s)
    }
    fn is_kw(&self, k: Kw) -> bool {
        matches!(self.peek(), Tok::Kw(x) if *x == k)
    }
    fn eat_sym(&mut self, s: &str) -> bool {
        if self.is_sym(s) {
            self.bump();
            true
        } else {
            false
        }
    }
    fn err<T>(&self, msg: impl Into<String>) -> PResult<T> {
        Err(Diagnostic::error(self.src, self.pos(), msg))
    }
    fn expect_sym(&mut self, s: &str) -> PResult<()> {
        if self.eat_sym(s) {
            Ok(())
        } else {
            self.err(format!("expected `{s}`, found {}", describe(self.peek())))
        }
    }
    fn ident(&mut self) -> PResult<String> {
        match self.peek().clone() {
            Tok::Ident(s) => {
                self.bump();
                Ok(s)
            }
            t => self.err(format!("expected identifier, found {}", describe(&t))),
        }
    }

    // ------------------------------------------------------------ statements

    fn statement(&mut self) -> PResult<Stmt> {
        let start = self.pos();
        match self.peek().clone() {
            Tok::Sym(";") => {
                self.bump();
                Ok(Stmt::Empty)
            }
            Tok::Sym("{") => {
                self.bump();
                let mut body = Vec::new();
                while !self.is_sym("}") {
                    if self.at_eof() {
                        return self.err("unclosed `{`");
                    }
                    body.push(self.statement()?);
                }
                self.bump();
                Ok(Stmt::Block(Rc::new(body)))
            }
            Tok::Kw(Kw::Module) => {
                self.bump();
                let name = self.ident()?;
                let params = self.params()?;
                let body = Rc::new(self.child_statements()?);
                Ok(Stmt::ModuleDef(Rc::new(ModuleDef { name, params, body })))
            }
            Tok::Kw(Kw::Function) => {
                self.bump();
                let name = self.ident()?;
                let params = self.params()?;
                self.expect_sym("=")?;
                let body = self.expr()?;
                self.expect_sym(";")?;
                Ok(Stmt::FunctionDef(Rc::new(FunctionDef {
                    name,
                    params,
                    body,
                })))
            }
            Tok::Kw(k @ (Kw::Use | Kw::Include)) => {
                self.bump();
                let path = match self.bump() {
                    Tok::Path(p) => p,
                    _ => return self.err("expected `<path>`"),
                };
                self.eat_sym(";");
                Ok(if k == Kw::Use {
                    Stmt::Use(path)
                } else {
                    Stmt::Include(path)
                })
            }
            Tok::Ident(name) if matches!(self.peek_at(1), Tok::Sym("=")) => {
                self.bump();
                self.bump();
                let expr = self.expr()?;
                let end = self.pos();
                self.expect_sym(";")?;
                Ok(Stmt::Assign {
                    name,
                    expr,
                    pos: start,
                    end,
                })
            }
            _ => self.instantiation_stmt(Modifiers::default()),
        }
    }

    /// Body of a module instantiation / definition / if: `;`, `{...}` or one statement.
    fn child_statements(&mut self) -> PResult<Vec<Stmt>> {
        if self.eat_sym(";") {
            return Ok(Vec::new());
        }
        if self.at_eof() {
            return self.err("missing `;` at end of statement");
        }
        if self.is_sym("{") {
            return match self.statement()? {
                Stmt::Block(v) => Ok(Rc::try_unwrap(v).unwrap_or_else(|rc| (*rc).clone())),
                s => Ok(vec![s]),
            };
        }
        Ok(vec![self.statement()?])
    }

    fn instantiation_stmt(&mut self, mut mods: Modifiers) -> PResult<Stmt> {
        loop {
            match self.peek() {
                Tok::Sym("*") => mods.disable = true,
                Tok::Sym("!") => mods.root = true,
                Tok::Sym("#") => mods.highlight = true,
                Tok::Sym("%") => mods.background = true,
                _ => break,
            }
            self.bump();
        }
        let pos = self.pos();
        if self.is_kw(Kw::If) {
            self.bump();
            self.expect_sym("(")?;
            let cond = self.expr()?;
            self.expect_sym(")")?;
            let then = Rc::new(self.child_statements()?);
            let els = if self.is_kw(Kw::Else) {
                self.bump();
                Some(Rc::new(self.child_statements()?))
            } else {
                None
            };
            return Ok(Stmt::If {
                cond,
                then,
                els,
                mods,
            });
        }
        let name = match self.peek().clone() {
            Tok::Ident(s) => s,
            Tok::Kw(Kw::For) => "for".into(),
            Tok::Kw(Kw::Let) => "let".into(),
            Tok::Kw(Kw::Echo) => "echo".into(),
            Tok::Kw(Kw::Assert) => "assert".into(),
            Tok::Kw(Kw::Each) => "each".into(),
            t => return self.err(format!("expected a statement, found {}", describe(&t))),
        };
        self.bump();
        let args = self.args()?;
        let children = Rc::new(self.child_statements()?);
        Ok(Stmt::Instantiate(Instantiation {
            name,
            args,
            children,
            mods,
            pos,
        }))
    }

    fn params(&mut self) -> PResult<Vec<Param>> {
        self.expect_sym("(")?;
        let mut out = Vec::new();
        while !self.eat_sym(")") {
            let name = self.ident()?;
            let default = if self.eat_sym("=") {
                Some(self.expr()?)
            } else {
                None
            };
            out.push(Param { name, default });
            if !self.eat_sym(",") {
                self.expect_sym(")")?;
                break;
            }
        }
        Ok(out)
    }

    fn args(&mut self) -> PResult<Vec<Arg>> {
        self.expect_sym("(")?;
        self.args_after_paren()
    }

    fn args_after_paren(&mut self) -> PResult<Vec<Arg>> {
        let mut out = Vec::new();
        while !self.eat_sym(")") {
            let named =
                matches!(self.peek(), Tok::Ident(_)) && matches!(self.peek_at(1), Tok::Sym("="));
            let name = if named {
                let n = self.ident()?;
                self.bump();
                Some(n)
            } else {
                None
            };
            let expr = self.expr()?;
            out.push(Arg { name, expr });
            if !self.eat_sym(",") {
                self.expect_sym(")")?;
                break;
            }
        }
        Ok(out)
    }

    // ------------------------------------------------------------ expressions

    pub fn expr(&mut self) -> PResult<Expr> {
        let pos = self.pos();
        match self.peek() {
            Tok::Kw(Kw::Function) if matches!(self.peek_at(1), Tok::Sym("(")) => {
                self.bump();
                let params = self.params()?;
                let body = self.expr()?;
                Ok(Expr::FunctionLit(Rc::new(FunctionDef {
                    name: "function".into(),
                    params,
                    body,
                })))
            }
            Tok::Kw(Kw::Let) => {
                self.bump();
                let a = self.args()?;
                Ok(Expr::Let(a, Box::new(self.expr()?)))
            }
            Tok::Kw(k @ (Kw::Assert | Kw::Echo)) => {
                let k = *k;
                self.bump();
                let a = self.args()?;
                let body = if self.expr_can_start() {
                    Some(Box::new(self.expr()?))
                } else {
                    None
                };
                Ok(if k == Kw::Assert {
                    Expr::Assert(a, body, pos)
                } else {
                    Expr::Echo(a, body, pos)
                })
            }
            _ => self.ternary(),
        }
    }

    fn expr_can_start(&self) -> bool {
        !matches!(
            self.peek(),
            Tok::Sym(")" | "]" | ";" | "," | ":" | "}") | Tok::Eof
        )
    }

    fn ternary(&mut self) -> PResult<Expr> {
        let c = self.binary(0)?;
        if self.eat_sym("?") {
            let a = self.expr()?;
            self.expect_sym(":")?;
            let b = self.expr()?;
            return Ok(Expr::Ternary(Box::new(c), Box::new(a), Box::new(b)));
        }
        Ok(c)
    }

    fn binary(&mut self, level: usize) -> PResult<Expr> {
        const LEVELS: &[&[(&str, BinOp)]] = &[
            &[("||", BinOp::Or)],
            &[("&&", BinOp::And)],
            &[("==", BinOp::Eq), ("!=", BinOp::Ne)],
            &[
                ("<", BinOp::Lt),
                ("<=", BinOp::Le),
                (">", BinOp::Gt),
                (">=", BinOp::Ge),
            ],
            &[("+", BinOp::Add), ("-", BinOp::Sub)],
            &[("*", BinOp::Mul), ("/", BinOp::Div), ("%", BinOp::Mod)],
        ];
        if level == LEVELS.len() {
            return self.unary();
        }
        let mut l = self.binary(level + 1)?;
        'outer: loop {
            for (sym, op) in LEVELS[level] {
                if self.is_sym(sym) {
                    self.bump();
                    let r = self.binary(level + 1)?;
                    l = Expr::Binary(*op, Box::new(l), Box::new(r));
                    continue 'outer;
                }
            }
            return Ok(l);
        }
    }

    fn unary(&mut self) -> PResult<Expr> {
        for (s, op) in [("-", UnOp::Neg), ("+", UnOp::Plus), ("!", UnOp::Not)] {
            if self.eat_sym(s) {
                return Ok(Expr::Unary(op, Box::new(self.unary()?)));
            }
        }
        let base = self.postfix()?;
        if self.eat_sym("^") {
            return Ok(Expr::Binary(
                BinOp::Pow,
                Box::new(base),
                Box::new(self.unary()?),
            ));
        }
        Ok(base)
    }

    fn postfix(&mut self) -> PResult<Expr> {
        let mut e = self.primary()?;
        loop {
            let pos = self.pos();
            if self.eat_sym("(") {
                let args = self.args_after_paren()?;
                e = Expr::Call(Box::new(e), args, pos);
            } else if self.eat_sym("[") {
                let idx = self.expr()?;
                self.expect_sym("]")?;
                e = Expr::Index(Box::new(e), Box::new(idx));
            } else if self.eat_sym(".") {
                let m = self.ident()?;
                e = Expr::Member(Box::new(e), m);
            } else {
                return Ok(e);
            }
        }
    }

    fn primary(&mut self) -> PResult<Expr> {
        let pos = self.pos();
        match self.bump() {
            Tok::Num(v) => Ok(Expr::Num(v)),
            Tok::Str(s) => Ok(Expr::Str(s)),
            Tok::Kw(Kw::True) => Ok(Expr::Bool(true)),
            Tok::Kw(Kw::False) => Ok(Expr::Bool(false)),
            Tok::Kw(Kw::Undef) => Ok(Expr::Undef),
            Tok::Ident(n) => Ok(Expr::Var(n, pos)),
            Tok::Sym("(") => {
                let e = self.expr()?;
                self.expect_sym(")")?;
                Ok(e)
            }
            Tok::Sym("[") => self.vector(),
            t => {
                self.i -= 1;
                self.err(format!("expected an expression, found {}", describe(&t)))
            }
        }
    }

    /// After `[`: empty vector, range, or list (comprehension).
    fn vector(&mut self) -> PResult<Expr> {
        if self.eat_sym("]") {
            return Ok(Expr::Vector(Vec::new()));
        }
        let first = self.vec_elem()?;
        if let VecElem::Expr(start) = &first {
            if self.eat_sym(":") {
                let second = self.expr()?;
                let r = if self.eat_sym(":") {
                    let end = self.expr()?;
                    Expr::Range(
                        Box::new(start.clone()),
                        Some(Box::new(second)),
                        Box::new(end),
                    )
                } else {
                    Expr::Range(Box::new(start.clone()), None, Box::new(second))
                };
                self.expect_sym("]")?;
                return Ok(r);
            }
        }
        let mut elems = vec![first];
        while self.eat_sym(",") {
            if self.is_sym("]") {
                break;
            }
            elems.push(self.vec_elem()?);
        }
        self.expect_sym("]")?;
        Ok(Expr::Vector(elems))
    }

    fn vec_elem(&mut self) -> PResult<VecElem> {
        match self.peek() {
            Tok::Kw(Kw::For) => {
                self.bump();
                self.expect_sym("(")?;
                let init = self.assignments_until(&[")", ";"])?;
                if self.eat_sym(";") {
                    let cond = self.expr()?;
                    self.expect_sym(";")?;
                    let update = self.assignments_until(&[")"])?;
                    self.expect_sym(")")?;
                    let body = self.vec_elem()?;
                    return Ok(VecElem::CFor(init, cond, update, Box::new(body)));
                }
                self.expect_sym(")")?;
                Ok(VecElem::For(init, Box::new(self.vec_elem()?)))
            }
            Tok::Kw(Kw::If) => {
                self.bump();
                self.expect_sym("(")?;
                let c = self.expr()?;
                self.expect_sym(")")?;
                let a = self.vec_elem()?;
                let b = if self.is_kw(Kw::Else) {
                    self.bump();
                    Some(Box::new(self.vec_elem()?))
                } else {
                    None
                };
                Ok(VecElem::If(c, Box::new(a), b))
            }
            Tok::Kw(Kw::Let) if self.generator_follows_let() => {
                self.bump();
                let a = self.args()?;
                Ok(VecElem::Let(a, Box::new(self.vec_elem()?)))
            }
            Tok::Kw(Kw::Each) => {
                self.bump();
                Ok(VecElem::Each(Box::new(self.vec_elem()?)))
            }
            Tok::Sym("(") if matches!(self.peek_at(1), Tok::Kw(Kw::For | Kw::If | Kw::Each)) => {
                self.bump();
                let inner = self.vec_elem()?;
                self.expect_sym(")")?;
                Ok(VecElem::Group(Box::new(inner)))
            }
            _ => Ok(VecElem::Expr(self.expr()?)),
        }
    }

    /// `let(...)` inside `[...]` is a generator only when followed by a generator keyword.
    fn generator_follows_let(&self) -> bool {
        // Find the matching `)` of let(...) and inspect the next token.
        let mut depth = 0i32;
        let mut k = 1;
        loop {
            match self.peek_at(k) {
                Tok::Sym("(") | Tok::Sym("[") | Tok::Sym("{") => depth += 1,
                Tok::Sym(")") | Tok::Sym("]") | Tok::Sym("}") => {
                    depth -= 1;
                    if depth == 0 {
                        return matches!(
                            self.peek_at(k + 1),
                            Tok::Kw(Kw::For | Kw::If | Kw::Each | Kw::Let)
                        );
                    }
                }
                Tok::Eof => return false,
                _ => {}
            }
            k += 1;
        }
    }

    fn assignments_until(&mut self, stops: &[&str]) -> PResult<Vec<Arg>> {
        let mut out = Vec::new();
        while !stops.iter().any(|s| self.is_sym(s)) {
            let name = self.ident()?;
            self.expect_sym("=")?;
            let expr = self.expr()?;
            out.push(Arg {
                name: Some(name),
                expr,
            });
            if !self.eat_sym(",") {
                break;
            }
        }
        Ok(out)
    }
}

fn describe(t: &Tok) -> String {
    match t {
        Tok::Num(v) => format!("number `{v}`"),
        Tok::Str(_) => "string".into(),
        Tok::Ident(s) => format!("`{s}`"),
        Tok::Path(p) => format!("`<{p}>`"),
        Tok::Kw(k) => format!("keyword `{}`", format!("{k:?}").to_lowercase()),
        Tok::Sym(s) => format!("`{s}`"),
        Tok::Eof => "end of file".into(),
    }
}
