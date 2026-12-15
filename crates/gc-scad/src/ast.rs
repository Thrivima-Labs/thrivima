//! OpenSCAD syntax tree.

use std::rc::Rc;

#[derive(Debug, Clone, PartialEq)]
pub enum Expr {
    Num(f64),
    Str(String),
    Bool(bool),
    Undef,
    Var(String, usize),
    Vector(Vec<VecElem>),
    Range(Box<Expr>, Option<Box<Expr>>, Box<Expr>),
    Unary(UnOp, Box<Expr>),
    Binary(BinOp, Box<Expr>, Box<Expr>),
    Ternary(Box<Expr>, Box<Expr>, Box<Expr>),
    Call(Box<Expr>, Vec<Arg>, usize),
    Index(Box<Expr>, Box<Expr>),
    Member(Box<Expr>, String),
    Let(Vec<Arg>, Box<Expr>),
    FunctionLit(Rc<FunctionDef>),
    Assert(Vec<Arg>, Option<Box<Expr>>, usize),
    Echo(Vec<Arg>, Option<Box<Expr>>, usize),
}

/// Element of a vector literal / list comprehension.
#[derive(Debug, Clone, PartialEq)]
pub enum VecElem {
    Expr(Expr),
    /// `for (a = .., b = ..) elem`
    For(Vec<Arg>, Box<VecElem>),
    /// `for (init; cond; update) elem`
    CFor(Vec<Arg>, Expr, Vec<Arg>, Box<VecElem>),
    If(Expr, Box<VecElem>, Option<Box<VecElem>>),
    Let(Vec<Arg>, Box<VecElem>),
    Each(Box<VecElem>),
    /// Parenthesised generator, e.g. `[ (for (i=x) i) ]` is just grouping.
    Group(Box<VecElem>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnOp {
    Neg,
    Plus,
    Not,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinOp {
    Add,
    Sub,
    Mul,
    Div,
    Mod,
    Pow,
    Lt,
    Le,
    Gt,
    Ge,
    Eq,
    Ne,
    And,
    Or,
}

/// A call/definition argument: positional (`name == None`) or named.
#[derive(Debug, Clone, PartialEq)]
pub struct Arg {
    pub name: Option<String>,
    pub expr: Expr,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Param {
    pub name: String,
    pub default: Option<Expr>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FunctionDef {
    pub name: String,
    pub params: Vec<Param>,
    pub body: Expr,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ModuleDef {
    pub name: String,
    pub params: Vec<Param>,
    pub body: Rc<Vec<Stmt>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Modifiers {
    pub disable: bool,    // *
    pub root: bool,       // !
    pub highlight: bool,  // #
    pub background: bool, // %
}

#[derive(Debug, Clone, PartialEq)]
pub enum Stmt {
    Assign {
        name: String,
        expr: Expr,
        pos: usize,
        end: usize,
    },
    ModuleDef(Rc<ModuleDef>),
    FunctionDef(Rc<FunctionDef>),
    Instantiate(Instantiation),
    If {
        cond: Expr,
        then: Rc<Vec<Stmt>>,
        els: Option<Rc<Vec<Stmt>>>,
        mods: Modifiers,
    },
    Block(Rc<Vec<Stmt>>),
    Use(String),
    Include(String),
    Empty,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Instantiation {
    pub name: String,
    pub args: Vec<Arg>,
    pub children: Rc<Vec<Stmt>>,
    pub mods: Modifiers,
    pub pos: usize,
}
