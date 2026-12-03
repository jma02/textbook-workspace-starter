window.MathJax = {
  tex: {
    inlineMath: [['$','$'],['\\(','\\)']],
    displayMath: [['\\[','\\]'],['$$','$$']],
    tags: 'none',
    packages: {'[+]':['ams','noerrors']},
    macros: {'RR':'\\mathbb{R}', 'EE':'\\mathbb{E}', 'Var':'\\operatorname{Var}', 'Cov':'\\operatorname{Cov}'}
  },
  options: {enableMenu:false, ignoreHtmlClass:'no-mathjax'},
  chtml: {
    displayAlign: 'left',
    displayIndent: '0em',
    mtextInheritFont: true,
    fontURL: 'https://cdn.jsdelivr.net/npm/mathjax@3/es5/output/chtml/fonts/woff-v2',
  },
  startup: {typeset: false}
};
